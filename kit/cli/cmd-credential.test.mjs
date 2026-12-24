#!/usr/bin/env node
// `lively github login | status | logout`(#6807) — 가짜 gh 와 가짜 게이트웨이로 진짜 CLI 를 돌린다.
//  실행: node kit/cli/cmd-credential.test.mjs
//
//  사양(«상태 × 기대»):
//   로그인 성공              → 토큰이 서버의 내 «git 인증»에 한 번 저장된다 · 사람이 할 일(주소와 코드)이 화면에 나온다
//   어떻게 끝나든             → 잠깐 쓴 폴더가 남지 않는다 · 토큰이 화면에 나오지 않는다 · 이 컴퓨터의 gh 로그인과 git 설정이 그대로다
//   GH_TOKEN 이 환경에 있다     → gh 에게 넘기지 않는다(있으면 gh 가 로그인을 거절한다)
//   갱신이 필요한 로그인만 준다    → 저장하지 않는다 · 다른 길을 알린다 · 실패
//   로그인을 마치지 못했다 · gh 가 없다 · 서버가 저장을 거절한다 · 기다리다 끊는다(끊기 · 끝내기 · 터미널 닫기) → 저장되지 않는다 · 실패
//   맥 · 윈도우               → 로그인을 시작하지 않는다(gh 가 그 컴퓨터의 암호 저장소에 있는 로그인을 지운다) · 다른 길을 알린다
//   워크스페이스가 여럿인 서버의 세션   → 읽기 · 저장 · 지우기 · 상태가 모두 이 셸의 워크스페이스를 싣는다
//   --no-expiring 을 모르는 옛 gh  → 그 옵션 없이 한 번 더 한다
//   같은 호스트에 SSH 키가 등록돼 있다 → 로그인을 시작하지 않는다. --replace 를 주면 바꾼다
//   logout                → 내 HTTPS 등록만 지운다. SSH 등록이거나 없으면 아무것도 지우지 않는다
//   status                → 저장한 로그인 · 연결 계정 · 만료 · 꺼 둠 · 없음 이 서로 다른 말이다
//   앱 세션                 → 실패 · 서버도 gh 도 부르지 않는다(그 열쇠로는 거절된다) · 일반 세션에서 하라고 알린다
//   모르는 하위 명령            → 실패 · 서버를 부르지 않는다
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closedPath, nodeOnlyDir, sandboxEnv, WIN, writeStubBin } from "../testlib/os-sandbox.mjs";
import { credentialCommands, deviceCode, expiringLogin } from "./cmd-credential.mjs";

let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const TOKEN = "gho_SECRETVALUE";

// ── 순수 — 진짜 gh 2.108 이 찍고 적는 모양 ──
const PRINTED = "\n! First copy your one-time code: AB12-CD34\nOpen this URL to continue in your web browser: https://github.com/login/device\n";
assert.deepEqual(deviceCode(PRINTED), { code: "AB12-CD34", url: "https://github.com/login/device" });
for (const partial of ["", PRINTED.slice(0, 40), "! First copy your one-time code: AB12-CD34\n", "Open this URL to continue in your web browser: https://github.com/login/device\n"]) assert.equal(deviceCode(partial), null, partial);
ok("사람이 할 일은 코드와 주소가 다 나온 뒤에만 꺼낸다");
const PLAIN = `github.com:\n    git_protocol: https\n    users:\n        octocat:\n            oauth_token: ${TOKEN}\n    user: octocat\n    oauth_token: ${TOKEN}\n`;
const REFRESH = "github.com:\n    git_protocol: https\n    users:\n        octocat:\n            refreshable_oauth_token:\n                access_token: ghu_A\n                refresh_token: ghr_B\n                expires_in: \"28800\"\n    user: octocat\n";
assert.deepEqual([expiringLogin(PLAIN), expiringLogin(REFRESH), expiringLogin("")], [false, true, false]);
ok("갱신해야 하는 로그인을 gh 가 적은 모양으로 가린다");

for (const platform of ["darwin", "win32"]) {
  const said = [], touched = [], no = (what) => () => { touched.push(what); return {}; };
  const { cmdGithub } = credentialCommands({ platform, die: (m) => { said.push(m); throw new Error("die"); }, api: no("api"), has: () => true, hostEffects: { spawn: no("gh"), spawnSync: no("gh") }, bold: String, dim: String });
  await assert.rejects(cmdGithub(["login"]), /^Error: die$/);
  assert.deepEqual(touched, [], platform); assert.ok(said[0].includes("https://github.com/settings/tokens/new"), said[0]);
}
ok("맥과 윈도우에서는 gh 로그인을 시작하지 않고, 토큰을 만들어 등록하는 길을 알린다");

//  껍데기 gh 가 POSIX 실행 파일이라 윈도우에서는 여기까지다(제품은 거기서 gh.exe 를 부른다).
if (WIN) { console.log(`\ncmd-credential: ${pass} passed (윈도우: 순수 판정만)`); process.exit(0); }

const CLI = fileURLToPath(new URL("./lively.mjs", import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lively-gh-test-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));

// ── 가짜 게이트웨이 ──
let creds = [], lease = {}, refuse = 0; const calls = [];
const server = http.createServer((q, r) => {
  let b = ""; q.on("data", (c) => { b += c; }); q.on("end", () => {
    const body = b ? JSON.parse(b) : null, key = `${q.method} ${q.url}`;
    calls.push({ key, body, ws: q.headers["x-lively-workspace"] ?? null });
    const say = (code, j) => { r.writeHead(code, { "content-type": "application/json" }); r.end(JSON.stringify(j)); };
    if (key === "GET /api/ui/me/git-credential") return say(200, { credentials: creds });
    if (key === "POST /api/ui/me/git-credential/lease") return say(200, lease);
    if (refuse && q.method === "POST") return say(refuse, { error: "안 됩니다" });
    if (key === "POST /api/ui/me/git-credential") return say(200, { credential: { host: body.host, kind: body.kind } });
    if (key === "POST /api/ui/me/git-credential/delete") return say(200, { deleted: true });
    say(404, { error: key });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const writes = () => calls.filter((c) => c.key.startsWith("POST") && !c.key.endsWith("/lease"));

// ── 가짜 gh — 받은 것을 적고, GH_STUB 이 시키는 대로 끝난다 ──
const LOG = path.join(root, "gh.log");
const bin = path.join(root, "bin");
writeStubBin(bin, "gh", `
import fs from "node:fs"; import path from "node:path";
const a = process.argv.slice(2), dir = process.env.GH_CONFIG_DIR, mode = process.env.GH_STUB;
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ a, dir, pid: process.pid, token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "", git: process.env.GIT_CONFIG_GLOBAL || "", bus: process.env.DBUS_SESSION_BUS_ADDRESS || "" }) + "\\n");
const put = (s) => fs.writeFileSync(path.join(dir, "hosts.yml"), s);
if (a[1] === "token") { process.stdout.write(${JSON.stringify(TOKEN)} + "\\n"); process.exit(0); }
if (mode === "old" && a.includes("--no-expiring")) { process.stderr.write("unknown flag: --no-expiring\\n\\nUsage: gh auth login [flags]\\n"); process.exit(1); }
process.stderr.write(${JSON.stringify(PRINTED)});
if (mode === "wait") { put(${JSON.stringify(PLAIN)}); setInterval(() => {}, 1000); }
else if (mode === "fail") { put(${JSON.stringify(PLAIN)}); process.stderr.write("failed to authenticate via web browser: context deadline exceeded\\n"); process.exit(1); }
else { put(mode === "refresh" ? ${JSON.stringify(REFRESH)} : ${JSON.stringify(PLAIN)}); process.stderr.write("✓ Authentication complete.\\n✓ Logged in as octocat\\n"); process.exit(0); }
`);
const nodeBin = nodeOnlyDir(root);

/** 라이블리에 로그인돼 있고, 사람이 gh 와 git 을 이미 쓰는 홈에서 한 번 돌린다. 어떻게 끝나든 지켜야 할 것을 여기서 본다. */
async function cli(args, { mode = "ok", gh = true, env = {}, during } = {}) {
  const home = fs.mkdtempSync(path.join(root, "home-")), tmp = fs.mkdtempSync(path.join(root, "tmp-"));
  const put = (rel, text) => { const p = path.join(home, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  put(".lively/token", "lvk_test"); put(".lively/gateway-url", `http://127.0.0.1:${server.address().port}`);
  put(".config/gh/hosts.yml", "github.com:\n    user: mine\n"); put(".gitconfig", "[user]\n\tname = 사람\n");
  const shot = () => fs.readdirSync(home, { recursive: true }).sort().filter((f) => fs.statSync(path.join(home, f)).isFile()).map((f) => `${f}=${fs.readFileSync(path.join(home, f), "utf8")}`).join("\n");
  const before = shot();
  fs.rmSync(LOG, { force: true }); calls.length = 0;
  const child = spawn(process.execPath, [CLI, "github", ...args], {
    //  TEMP — sandbox 모드는 임시 폴더 안의 실행 파일만 연다. 껍데기 gh 가 있는 root 를 거기 넣고, 제품이 쓰는 임시 폴더(TMPDIR)는 따로 둬 남은 것을 센다.
    env: { ...process.env, ...sandboxEnv({ home, tmp }), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", TEMP: root, GH_CONFIG_DIR: "", XDG_CONFIG_HOME: "", GH_STUB: mode, GH_TOKEN: "", GITHUB_TOKEN: "", LIVELY_APP_ID: "", PATH: closedPath(gh ? `${bin}${path.delimiter}${nodeBin}` : nodeBin), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
  const closed = new Promise((r) => child.on("close", (code) => r(code)));
  if (during) await during(child, () => out);
  const code = await closed;
  const ran = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  assert.ok(!out.includes(TOKEN) && !out.includes("ghu_A") && !out.includes("ghr_B"), `토큰이 화면에 나왔다: ${args}`);
  assert.deepEqual(fs.readdirSync(tmp), [], `잠깐 쓴 폴더가 남았다: ${args} ${mode}`);
  assert.equal(shot(), before, `이 컴퓨터의 gh 로그인이나 git 설정이 바뀌었다: ${args} ${mode}`);
  for (const r of ran) {
    assert.ok(r.dir && r.dir.startsWith(tmp) && r.git.startsWith(tmp) && r.bus.startsWith(`unix:path=${tmp}`), `gh 가 이 컴퓨터의 설정이나 암호 저장소를 본다: ${JSON.stringify(r)}`);
    assert.equal(r.token, "", "환경의 토큰이 gh 에게 넘어갔다");
  }
  return { code, out, ran };
}
const https = { host: "github.com", kind: "https" }, ssh = { host: "github.com", kind: "ssh" };

try {
  {
    creds = [];
    const r = await cli(["login"], { env: { GH_TOKEN: "ambient", GITHUB_TOKEN: "ambient" } });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(writes().map((c) => [c.key, c.body.kind, c.body.host, c.body.token]), [["POST /api/ui/me/git-credential", "https", "github.com", TOKEN]]);
    assert.ok(r.out.includes("AB12-CD34") && r.out.includes("https://github.com/login/device"), r.out);
    const login = r.ran[0].a;
    assert.deepEqual(login.slice(0, 2), ["auth", "login"]); assert.ok(login.includes("--no-expiring"));
    assert.deepEqual(login[login.indexOf("--scopes") + 1].split(",").sort(), ["gist", "read:org", "repo", "workflow"]);
    ok("로그인 성공: 코드와 주소를 보이고, 받은 토큰을 서버에 한 번 저장한다. 환경의 GH_TOKEN 은 넘기지 않는다");
  }
  for (const [mode, name] of [["refresh", "갱신이 필요한 로그인만 준다"], ["fail", "로그인을 마치지 못했다"]]) {
    const r = await cli(["login"], { mode });
    assert.notEqual(r.code, 0, name); assert.ok(r.ran.length > 0, "★ 배선 — gh 가 불리지 않았다"); assert.deepEqual(writes(), [], name);
    ok(`${name}: 저장하지 않고 실패로 끝난다`);
  }
  {
    const r = await cli(["login"], { gh: false });
    assert.notEqual(r.code, 0); assert.deepEqual([r.ran, writes()], [[], []]); assert.ok(r.out.includes("https://github.com/settings/tokens/new"), r.out);
    ok("gh 가 없다: 저장하지 않고, 토큰을 만들어 등록하는 길을 알린다");
  }
  {
    const r = await cli(["login"], { mode: "old" });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.ran.filter((x) => x.a[1] === "login").map((x) => x.a.includes("--no-expiring")), [true, false]);
    assert.equal(writes().length, 1);
    ok("--no-expiring 을 모르는 옛 gh: 그 옵션 없이 한 번 더 한다");
  }
  {
    refuse = 503; const r = await cli(["login"]); refuse = 0;
    assert.notEqual(r.code, 0); assert.equal(writes().length, 1, "★ 배선 — 저장을 시도하지 않았다");
    ok("서버가 저장을 거절한다: 실패로 끝난다");
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    let ghPid = 0;
    const r = await cli(["login"], { mode: "wait", during: async (child, text) => {
      for (let i = 0; i < 200 && !text().includes("AB12-CD34"); i++) await new Promise((f) => setTimeout(f, 50));
      assert.ok(text().includes("AB12-CD34"), "★ 배선 — 코드가 나오지 않았다");
      ghPid = JSON.parse(fs.readFileSync(LOG, "utf8").trim().split("\n")[0]).pid; child.kill(signal);
    } });
    assert.notEqual(r.code, 0); assert.deepEqual(writes(), []);
    let alive = true; for (let i = 0; i < 40 && alive; i++) { try { process.kill(ghPid, 0); await new Promise((f) => setTimeout(f, 50)); } catch { alive = false; } }
    assert.equal(alive, false, "gh 가 남아 있다");
    ok(`코드를 넣기 전에 끊는다(${signal}): 저장하지 않고 gh 도 끝난다`);
  }
  {
    creds = [ssh];
    const r = await cli(["login"]);
    assert.notEqual(r.code, 0); assert.deepEqual([r.ran, writes()], [[], []]);
    const forced = await cli(["login", "--replace"]);
    assert.equal(forced.code, 0, forced.out); assert.equal(writes().length, 1);
    creds = [https, { host: "git.example.com", kind: "ssh" }];
    assert.equal((await cli(["login"])).code, 0); assert.equal(writes().length, 1);
    ok("같은 호스트에 SSH 키가 있으면 --replace 를 줘야 바꾼다. 다시 하는 로그인과 다른 호스트의 키는 상관없다");
  }
  {
    creds = [https]; assert.equal((await cli(["logout"])).code, 0);
    assert.deepEqual(writes().map((c) => [c.key, c.body]), [["POST /api/ui/me/git-credential/delete", { host: "github.com" }]]);
    for (const c of [[ssh], [{ host: "git.example.com", kind: "https" }], []]) { creds = c; assert.equal((await cli(["logout"])).code, 0); assert.deepEqual(writes(), [], JSON.stringify(c)); }
    ok("logout: 깃허브의 HTTPS 등록만 지운다. SSH 등록이거나 없으면 아무것도 지우지 않는다");
  }
  {
    const credential = { kind: "https", username: "x-access-token", token: TOKEN }, said = [];
    for (const l of [{ credential, source: "registered" }, { credential, source: "github-connect" }, { credential: null, reason: "github-reconnect" }, { credential: null, reason: "github-off" }, { credential: null, reason: "no-credential" }]) {
      lease = l; const r = await cli(["status"]); assert.equal(r.code, 0, r.out); said.push(r.out.trim());
    }
    assert.equal(new Set(said).size, 5, said.join("\n"));
    lease = { credential: null, reason: "ssh-credential" }; assert.equal((await cli([])).out.trim(), said[4]);
    lease = {}; assert.notEqual((await cli(["status"])).code, 0);
    ok("status: 다섯 상태가 서로 다른 말이다. 하위 명령이 없으면 status 다. 서버의 답이 이상하면 실패다");
  }
  {
    const ws = [], credential = { kind: "https", username: "x-access-token", token: TOKEN };
    creds = [https]; lease = { credential, source: "registered" };
    for (const args of [["login"], ["status"], ["logout"]]) { assert.equal((await cli(args, { env: { LVLY_TENANT_SLUG: "acme" } })).code, 0); ws.push(...calls.map((c) => `${c.key} ${c.ws}`)); }
    const at = "/api/ui/me/git-credential";
    assert.deepEqual(ws, [`GET ${at} acme`, `POST ${at} acme`, `POST ${at}/lease acme`, `GET ${at} acme`, `POST ${at}/delete acme`]);
    await cli(["status"], { env: { LVLY_TENANT_SLUG: "" } }); assert.deepEqual(calls.map((c) => c.ws), [null]);
    ok("워크스페이스가 여럿인 서버: 읽기 · 저장 · 지우기 · 상태가 모두 이 셸의 워크스페이스를 싣는다");
  }
  for (const args of [["login"], ["status"], ["logout"]]) {
    const r = await cli(args, { env: { LIVELY_APP_ID: "notes" } });
    assert.notEqual(r.code, 0, args[0]); assert.deepEqual([calls, r.ran], [[], []], args[0]); assert.ok(r.out.includes("일반 세션"), r.out);
  }
  ok("앱 세션: 아무것도 부르지 않고 일반 세션에서 하라고 알린다");
  {
    const r = await cli(["logn"]);
    assert.notEqual(r.code, 0); assert.deepEqual([calls, r.ran], [[], []]);
    ok("모르는 하위 명령: 아무것도 부르지 않고 실패로 끝난다");
  }
} finally { server.close(); server.closeAllConnections?.(); }
console.log(`\ncmd-credential: ${pass} passed`);
