#!/usr/bin/env node
// 샌드박스의 git · gh 가 내 토큰을 서버에서 받는 도우미(#6807). 진짜 git 과 가짜 게이트웨이로 돌린다.
//  실행: node kit/cli/lively-credential.test.mjs
//
//  사양(«무엇을 묻나 × 서버의 답 × 기대»):
//   A  git get · https · 토큰 있음              → username/password 두 줄. 서버에는 자리만 묻는다
//      토큰 없음 · 연결 만료 · 꺼 둠 · 미등록 포트    → 빈손 · 고치는 길 한 줄 · 종료 0
//      서버가 이 물음을 모른다(400 · 404)           → 빈손 · 아무 말 없음
//      서버가 고장 · 글이 JSON 이 아님 · 안 닿음       → 빈손 · 한 줄
//      라이블리 열쇠가 없다 · 거절됐다(401)          → 빈손 · 한 줄
//      평문 자리 · 호스트가 아닌 값 · 빈 입력        → 서버에 묻지도 않는다
//      줄바꿈이 든 토큰                        → 내보내지 않는다(git 의 답 형식을 깨뜨린다)
//   B  git erase — 거절당한 것이 우리가 준 토큰이면 고치는 길 한 줄, 사람이 따로 걸어 둔 것이면 말 없음 · store 는 서버를 부르지 않는다
//   C  token <호스트> — 토큰 한 줄(0) / 없으면 빈손(1) / 호스트가 아니면 2
//   D  올리는 중(git push)이고 연결한 계정의 토큰일 때만 «받기만 될 수 있다» 고 알린다
//   E  진짜 git 이 우리 도우미 줄로 받는다 · 사람이 이 샌드박스에서 한 로그인이 있으면 서버에 묻지 않는다
//   F  앱 세션(LIVELY_HOME 에 앱의 열쇠가 있다)    → 앱의 열쇠가 아니라 이 홈의 열쇠로 묻는다
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxEnv, WIN } from "../testlib/os-sandbox.mjs";
import { calledByPush, gitAttrs, hintOf, originOf, rejectedHint } from "./lively-credential.mjs";

const HELPER = fileURLToPath(new URL("./lively-credential.mjs", import.meta.url));
let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lively-cred-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));

// ── 가짜 게이트웨이 ──
let answer = {}, status = 200; const seen = [];
const server = http.createServer((q, r) => {
  let b = ""; q.on("data", (c) => { b += c; }); q.on("end", () => {
    seen.push({ url: q.url, auth: q.headers.authorization, ws: q.headers["x-lively-workspace"], body: JSON.parse(b || "null") });
    r.writeHead(status, { "content-type": "application/json" }); r.end(typeof answer === "string" ? answer : JSON.stringify(answer));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const MINE = { credential: { kind: "https", username: "octo", token: "ghp_MINE" }, source: "registered", reason: null };
const APP = { credential: { kind: "https", username: "x-access-token", token: "ghu_APP" }, source: "github-connect", reason: null };
const none = (reason) => ({ credential: null, source: null, reason });

function mkHome({ token = "lvk_test", gateway = BASE } = {}) {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  fs.mkdirSync(path.join(home, ".lively"));
  if (token) fs.writeFileSync(path.join(home, ".lively", "token"), `${token}\n`);
  fs.writeFileSync(path.join(home, ".lively", "gateway-url"), gateway);
  return home;
}
//  홈 · 신원 · 임시 폴더는 시험의 것이고, 나가는 일은 이 파일이 세운 127.0.0.1 서버에만 닿는다(sandbox 모드).
const envOf = (home, over = {}) => ({
  ...process.env, ...sandboxEnv({ home, tmp: root }), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LVLY_TENANT_SLUG: "",
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), GIT_TERMINAL_PROMPT: "0", ...over,
});
const run = (cmd, args, { home, input = "", env = {} }) => new Promise((done) => {
  const c = spawn(cmd, args, { env: envOf(home, env), stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = ""; c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; });
  c.stdin.on("error", () => {}); c.on("close", (code) => done({ code, out, err })); c.stdin.end(input);
});
const helper = (home, args, input, env) => run(process.execPath, [HELPER, ...args], { home, input, env });
const ASK = "protocol=https\nhost=github.com\n\n";
const reset = (a, s = 200) => { answer = a; status = s; seen.length = 0; };
const oneLine = (s) => s.trim().split("\n").length === 1 && s.trim() !== "";

try {
  const home = mkHome();
  // ── A ──
  reset(MINE);
  assert.deepEqual(await helper(home, ["git", "get"], ASK, { LVLY_TENANT_SLUG: "acme" }), { code: 0, out: "username=octo\npassword=ghp_MINE\n", err: "" });
  assert.deepEqual(seen, [{ url: "/api/ui/me/git-credential/lease", auth: "Bearer lvk_test", ws: "acme", body: { origin: "https://github.com" } }]);
  ok("A 토큰이 있으면 git 에게 두 줄로 답한다. 서버에는 자리만 묻는다");

  // ── F ──
  const app = mkHome({ token: "lvk_app", gateway: "http://127.0.0.1:9" });
  for (const args of [["git", "get"], ["token", "github.com"]]) {
    reset(MINE); const r = await helper(home, args, ASK, { LIVELY_HOME: app });
    assert.deepEqual([r.code, r.err, seen.map((s) => s.auth)], [0, "", ["Bearer lvk_test"]], args.join(" "));
  }
  ok("F 앱 세션에서도 이 홈의 열쇠로 묻는다");

  const said = new Set();
  for (const reason of ["no-credential", "ssh-credential", "github-reconnect", "github-off", "port-unregistered"]) {
    reset(none(reason));
    const r = await helper(home, ["git", "get"], ASK);
    assert.deepEqual([r.code, r.out, oneLine(r.err)], [0, "", true], `${reason}: ${r.err}`);
    said.add(r.err);
  }
  assert.equal(said.size, 4, "까닭마다 고치는 길이 갈리지 않는다(등록이 없는 두 경우만 같다)");
  ok("A 줄 것이 없으면 빈손으로 끝나고, 까닭마다 다른 고치는 길을 한 줄로 말한다");

  for (const s of [400, 404]) { reset({ error: "x" }, s); assert.deepEqual(await helper(home, ["git", "get"], ASK), { code: 0, out: "", err: "" }, String(s)); assert.equal(seen.length, 1); }
  ok("A 이 물음을 모르는 옛 서버면 아무 말 없이 빈손이다");

  for (const [a, s] of [[{ error: "x" }, 500], ["<html>", 200], [null, 200]]) {
    reset(a, s); const r = await helper(home, ["git", "get"], ASK);
    assert.deepEqual([r.code, r.out, oneLine(r.err)], [0, "", true], `${s} ${JSON.stringify(a)}: ${r.err}`);
  }
  const gone = http.createServer(); await new Promise((r) => gone.listen(0, "127.0.0.1", r));
  const closed = `http://127.0.0.1:${gone.address().port}`; await new Promise((r) => gone.close(r));
  const away = await helper(mkHome({ gateway: closed }), ["git", "get"], ASK);
  assert.deepEqual([away.code, away.out, oneLine(away.err)], [0, "", true], away.err);
  ok("A 서버가 고장 났거나 닿지 않으면 빈손으로 끝나고 한 줄로 말한다");

  reset(MINE, 401);
  const refused = await helper(home, ["git", "get"], ASK); assert.equal(seen.length, 1); seen.length = 0;
  const noKey = await helper(mkHome({ token: "" }), ["git", "get"], ASK); assert.equal(seen.length, 0, "열쇠가 없는데 물었다");
  for (const r of [refused, noKey]) assert.deepEqual([r.code, r.out, oneLine(r.err)], [0, "", true], r.err);
  assert.notEqual(refused.err, away.err, "열쇠 문제와 서버 고장이 같은 말이다");
  ok("A 라이블리 열쇠가 없거나 거절되면 빈손으로 끝나고, 서버 고장과 다른 한 줄을 말한다");

  reset(MINE);
  for (const input of ["protocol=http\nhost=github.com\n\n", "protocol=https\n\n", "protocol=https\nhost=a b\n\n", "protocol=https\nhost=github.com/x\n\n", ""]) assert.deepEqual(await helper(home, ["git", "get"], input), { code: 0, out: "", err: "" }, JSON.stringify(input));
  assert.equal(seen.length, 0);
  ok("A 평문 자리나 호스트가 아닌 값은 서버에 묻지도 않는다");

  for (const credential of [{ kind: "https", username: "octo", token: "a\nhost=evil" }, { kind: "https", username: "o\rx", token: "t" }, { kind: "https", username: "octo", token: "" }]) {
    reset({ ...MINE, credential }); assert.equal((await helper(home, ["git", "get"], ASK)).out, "", JSON.stringify(credential));
  }
  ok("A 줄바꿈이 들었거나 빈 값이면 내보내지 않는다");

  // ── B ──
  reset(MINE);
  const erase = (password) => helper(home, ["git", "erase"], `protocol=https\nhost=github.com\nusername=octo\npassword=${password}\n\n`);
  const ours = await erase("ghp_MINE");
  assert.deepEqual([ours.code, ours.out, oneLine(ours.err)], [0, "", true]); assert.ok(!ours.err.includes("ghp_MINE"), "토큰을 화면에 적었다");
  assert.deepEqual(await erase("OTHER"), { code: 0, out: "", err: "" });
  ok("B 거절당한 것이 우리가 준 토큰일 때만 고치는 길을 말한다");
  const ways = [rejectedHint(APP, "github.com", "ghu_APP"), rejectedHint(MINE, "github.com", "ghp_MINE"), rejectedHint(MINE, "git.example.com", "ghp_MINE")];
  assert.ok(ways.every(Boolean) && new Set(ways).size === 3);
  assert.equal(rejectedHint(none("no-credential"), "github.com", undefined), null);
  ok("B 고치는 길은 토큰이 온 곳과 호스트에 따라 다르다");
  reset(MINE);
  assert.deepEqual(await helper(home, ["git", "store"], ASK), { code: 0, out: "", err: "" });
  assert.equal(seen.length, 0);
  ok("B store 는 서버를 부르지 않는다");

  // ── C ──
  reset(MINE);
  assert.deepEqual(await helper(home, ["token", "github.com"]), { code: 0, out: "ghp_MINE\n", err: "" });
  reset(none("no-credential"));
  const noTok = await helper(home, ["token", "github.com"]);
  assert.deepEqual([noTok.code, noTok.out, oneLine(noTok.err)], [1, "", true]);
  seen.length = 0;
  for (const args of [["token", "../x"], ["token"], []]) assert.equal((await helper(home, args)).code, 2, args.join(" "));
  assert.equal(seen.length, 0);
  ok("C token: 있으면 한 줄, 없으면 종료 1, 호스트가 아니면 묻지 않고 종료 2");

  // ── D ──
  const tree = (rows) => (pid) => { const r = rows[pid]; if (!r) throw new Error("없음"); return { stat: `${pid} (${r.name ?? "x"}) S ${r.up} 1 1 0\n`, argv: r.argv }; };
  const P = [
    ["git push", { 9: { up: 8, argv: ["sh", "-c", "f"] }, 8: { up: 7, argv: ["/usr/lib/git-core/git", "remote-https", "origin", "https://x"] }, 7: { up: 1, argv: ["git", "push", "origin", "main"] } }, true],
    ["옵션 뒤의 push", { 9: { up: 1, argv: ["/usr/bin/git", "-C", "dir", "-c", "a=b", "--no-pager", "push"] } }, true],
    ["push 라는 이름의 원격을 받는다", { 9: { up: 1, argv: ["git", "fetch", "push"] } }, false],
    ["push 라는 폴더에서 받는다", { 9: { up: 1, argv: ["git", "-C", "push", "fetch"] } }, false],
    ["이름에 괄호가 든 프로세스를 지나", { 9: { up: 8, name: "a) S 3 (b", argv: ["node"] }, 8: { up: 1, argv: ["git", "push"] } }, true],
    ["프로세스를 읽지 못한다", {}, false],
  ];
  for (const [name, rows, want] of P) assert.equal(calledByPush(9, tree(rows)), want, name);
  ok("D 올리는 중인지를 위쪽 프로세스로 가린다");
  assert.notEqual(hintOf(APP, "github.com", true), null);
  assert.deepEqual([hintOf(APP, "github.com", false), hintOf(MINE, "github.com", true), hintOf(MINE, "github.com", false)], [null, null, null]);
  ok("D 연결한 계정의 토큰으로 올릴 때만 알린다");

  // ── 읽기 ──
  assert.deepEqual(gitAttrs("protocol=https\r\nhost=h\r\npassword=a=b\n\nhost=later"), { protocol: "https", host: "h", password: "a=b" });
  assert.deepEqual([{ protocol: "https", host: "GitHub.com" }, { protocol: "https", host: "h.kr:8443" }, { protocol: "ssh", host: "h" }, {}].map(originOf), ["https://github.com", "https://h.kr:8443", null, null]);
  ok("git 이 준 글을 읽는다: 첫 = 에서만 가르고 빈 줄에서 끝난다");

  // ── E — 진짜 git. 도우미 줄은 리눅스 샌드박스의 것이라 윈도우에서는 돌지 않는다 ──
  if (!WIN) {
    //  제품이 홈에 거는 줄을 그대로 쓴다(git-credential-materialize.ts 의 GIT_HELPER).
    const src = fs.readFileSync(new URL("../../src/org/credentials/git-credential-materialize.ts", import.meta.url), "utf8");
    const line = /export const GIT_HELPER = '([^\n]*)';\n/.exec(src)?.[1];
    assert.ok(line?.startsWith("!f()"), "★ 배선 — 제품의 도우미 줄을 못 찾았다");
    const h = mkHome(), lib = path.join(h, ".lively", "lib"); fs.mkdirSync(lib);
    fs.copyFileSync(HELPER, path.join(lib, "lively-credential.mjs"));
    fs.copyFileSync(fileURLToPath(new URL("../setup/host-effects.mjs", import.meta.url)), path.join(lib, "host-effects.mjs"));
    const git = (args, input = "") => run("git", args, { home: h, input });
    await git(["config", "--global", "--add", "credential.helper", line]);
    reset(MINE);
    const got = await git(["credential", "fill"], ASK);
    assert.equal(got.code, 0, got.err); assert.match(got.out, /username=octo\npassword=ghp_MINE\n/); assert.equal(seen.length, 1);
    reset(none("no-credential"));
    const no = await git(["credential", "fill"], ASK);
    assert.notEqual(no.code, 0); assert.ok(no.err.split("\n").some((l) => l.startsWith("라이블리:")), no.err);
    reset(MINE);
    const bad = await git(["credential", "reject"], "protocol=https\nhost=github.com\nusername=octo\npassword=ghp_MINE\n\n");
    assert.ok(bad.err.startsWith("라이블리:"), bad.err);
    reset(MINE);
    await git(["credential", "approve"], "protocol=https\nhost=github.com\nusername=octo\npassword=ghp_MINE\n\n");
    assert.equal(seen.length, 0);
    const leaked = fs.readdirSync(h, { recursive: true }).filter((f) => fs.statSync(path.join(h, f)).isFile() && fs.readFileSync(path.join(h, f), "utf8").includes("ghp_MINE"));
    assert.deepEqual(leaked, []);
    ok("E 진짜 git 이 도우미 줄로 받고, 없으면 까닭을 보이고, 거절되면 고치는 길을 보인다. 홈의 어떤 파일에도 토큰이 남지 않는다");

    //  사람이 직접 한 로그인 — gh 가 하듯 깃허브 자리의 도우미를 제 것으로 바꿔 둔다.
    await git(["config", "--global", "--add", "credential.https://github.com.helper", ""]);
    await git(["config", "--global", "--add", "credential.https://github.com.helper", '!f() { [ "$1" = get ] && printf "username=me\\npassword=OWN\\n"; }; f']);
    assert.match((await git(["credential", "fill"], ASK)).out, /password=OWN/);
    assert.equal(seen.length, 0);
    ok("E 사람이 이 샌드박스에서 한 로그인이 먼저다. 그때는 서버에 묻지도 않는다");

    //  진짜 push — 위쪽의 git push 를 /proc 으로 알아본다(리눅스만).
    if (fs.existsSync("/proc/self/stat")) {
      const remote = http.createServer((q, r) => { r.writeHead(q.headers.authorization ? 403 : 401, { "www-authenticate": 'Basic realm="x"' }); r.end(); });
      await new Promise((r) => remote.listen(0, "127.0.0.1", r));
      const at = `http://127.0.0.1:${remote.address().port}`, repo = path.join(root, "repo");
      const plain = (...a) => { const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { env: envOf(h), encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
      fs.mkdirSync(repo); plain("init", "-q"); plain("commit", "-q", "--allow-empty", "-m", "x");
      //  도우미는 평문 자리를 받지 않는다. 시험 서버가 평문이라, 자리만 깃허브로 바꿔 건네는 껍데기로 부른다.
      const wrap = `!f() { [ "$1" = get ] || exit 0; printf "protocol=https\\nhost=github.com\\n\\n" | node "$HOME/.lively/lib/lively-credential.mjs" git get; }; f`;
      const net = (...a) => run("git", ["-C", repo, "-c", `credential.${at}.helper=${wrap}`, ...a], { home: h });
      const note = `라이블리: ${hintOf(APP, "github.com", true)}`;
      reset(APP);
      const push = await net("push", `${at}/a/b.git`, "HEAD:refs/heads/x");
      assert.equal(seen.length, 1, `★ 배선 — 도우미가 불리지 않았다: ${push.err}`); assert.ok(push.err.includes(note), push.err);
      reset(APP);
      const fetch = await net("fetch", `${at}/a/b.git`);
      assert.equal(seen.length, 1, `★ 배선 — 도우미가 불리지 않았다: ${fetch.err}`); assert.ok(!fetch.err.includes(note), fetch.err);
      remote.close(); remote.closeAllConnections?.();
      ok("E 진짜 git push 에서만 «받기만 될 수 있다» 고 알린다");
    }
  }
} finally { server.close(); server.closeAllConnections?.(); }
console.log(`\nlively-credential: ${pass} passed`);
