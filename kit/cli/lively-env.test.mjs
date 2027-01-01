#!/usr/bin/env node
// 비밀값(#6811)을 샌드박스의 환경변수와 파일로 만드는 도우미 — 진짜 셸 · 진짜 CLI 와 가짜 게이트웨이로 돌린다.
//  실행: node kit/cli/lively-env.test.mjs
//
//  사양(«상태 × 기대»):
//   세션이 뜰 때(export)
//    E1 환경변수                      → 셸이 읽은 값이 글자 그대로다(따옴표 · $(…) · 백틱 · 줄바꿈 · 한글 · 끝 빈칸). 실행되지 않는다
//    E2 AI 계정과 겹치는 이름 · 이상한 이름이나 값  → 빠진다. 나머지는 들어간다
//    E3 저장한 것 없음                  → 찍는 것도 말도 없다
//    E4 열쇠 없음 · 거절 · 옛 서버 · 고장 · 이상한 답 · 안 닿음 · 대답 없음  → 찍는 것 없음 · 한 줄 · 종료 0 · 상한 안에 끝난다
//    E5 서버가 풀지 못한 이름             → 한 줄로 알린다. 나머지는 들어간다
//    E6 묻는 모양                      → 이 홈의 열쇠 · 이 셸의 워크스페이스
//    E7 회사 AWS 역할이 있다(#6813)       → 이 홈의 AWS 설정에 프로필이 생긴다. 셸이 읽을 줄은 그대로다. 비밀값이 없어도 그렇다
//    E8 AWS 프로필을 적지 못한다 · 역할의 모양이 다르다  → 한 줄로 알린다. 비밀값은 들어가고 종료 0
//   파일 종류
//    F1                              → 내 폴더(0700)의 파일(0600) · 줄바꿈 하나로 끝난다 · 환경변수에는 경로 · 메모리 위(/dev/shm)
//    F2 둘 자리를 못 믿는다(남도 여는 폴더 · 링크 · 파일) · 자리가 없다 · 쓰다 실패했다(가득 참)
//                                    → 파일 종류의 이름만 알리고 빠진다. 환경변수는 들어간다. 쓰던 폴더는 남지 않는다
//    F3 앞서 쓰던 폴더                   → 프로세스가 끝난 것만 지운다. 살아 있는 것 · 다른 컨테이너의 것 · 주인을 모르는 것은 둔다
//   lively env
//    C1 인자 없음                      → 이름과 종류만. 저장한 것이 없으면 한 줄
//    C2 -- 명령                       → 새로 받은 값이 들어간다(AI 계정과 겹치는 이름도). 인자 · 표준 입력 · 종료 코드 그대로. 끝나면 파일이 없다
//    C3 세션에 넣은 뒤 서버에서 지운 이름     → 명령의 환경에 없다. 이 셸의 다른 이름은 그대로
//    C4 명령이 없다 · -- 없이 썼다          → 쓰는 법 · 실패 · 서버를 부르지 않는다
//    C5 서버가 안 닿는다                  → 명령을 돌리지 않고 실패
//    C6 없는 명령 · 못 여는 명령 · 신호로 끝남 · 끄라는 신호 · Ctrl+C  → 127 · 126 · 128+번호 · 명령에 전한다 · 명령이 끝난다. 파일은 남지 않는다
//    C7 샌드박스가 아니다(맥 · 윈도우 · 격리 밖 리눅스) · 앱 세션이다  → 실패 · 서버를 부르지 않는다
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxEnv, writeStubBin } from "../testlib/os-sandbox.mjs";
import { envCommand, placeSecrets, shellQuote, usable } from "./lively-env.mjs";

let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };

for (const [platform, home, app, why] of [["darwin", "/Users/box_kim", "", /샌드박스/], ["win32", "C:/Users/box_kim", "", /샌드박스/], ["linux", "/home/kim", "", /샌드박스/], ["linux", "/home/box_kim", "sales", /이 앱의 도구만 쓰는 대화/]]) {
  const said = [], touched = [], no = (what) => () => { touched.push(what); return {}; };
  const die = (m) => { said.push(m); throw new Error("die"); };
  process.env.LIVELY_APP_ID = app;
  for (const args of [[], ["--", "true"]]) await assert.rejects(envCommand({ platform, home, die, say: no("say"), dim: (s) => s, api: no("api"), hostEffects: { fetch: no("fetch"), spawn: no("spawn") } }, args), /^Error: die$/);
  assert.deepEqual([touched, said.map((m) => why.test(m))], [[], [true, true]], `${platform} ${home}`);
}
delete process.env.LIVELY_APP_ID;
ok("C7 샌드박스가 아니거나 앱 세션이면 서버를 부르지 않고 까닭을 말하며 실패한다");
assert.deepEqual(usable([null, { name: "A;id", value: "x" }, { name: "1A", value: "x" }, { name: "A\nB", value: "x" }, { value: "x" }, { name: "A" }, { name: "A", value: "" }, { name: "A", value: "a\0b" }, { name: "A", value: 1 }, { name: "OK", value: "x" }]),
  [{ name: "OK", value: "x" }]);
assert.equal(shellQuote("a'b"), `'a'\\''b'`);
ok("E2 셸 줄로 만들 수 없는 이름과 값은 빠진다");
//  도우미를 부르는 껍데기도, 파일을 두는 자리(/dev/shm)도 리눅스 샌드박스의 것이다.
if (process.platform !== "linux") { console.log(`\nlively-env: ${pass} passed (리눅스가 아니면 순수 판정만)`); process.exit(0); }

const HELPER = fileURLToPath(new URL("./lively-env.mjs", import.meta.url)), CLI = fileURLToPath(new URL("./lively.mjs", import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lively-env-test-")));
const made = new Set();   // 메모리 위에 만들어진 폴더 — 시험이 끝나면 치운다
process.on("exit", () => { for (const d of [root, ...made]) fs.rmSync(d, { recursive: true, force: true }); });

// ── 가짜 게이트웨이 ──
let answer = {}, status = 200, silent = false; const seen = [];
const server = http.createServer((q, r) => {
  q.resume(); q.on("end", () => {
    seen.push({ key: `${q.method} ${q.url}`, auth: q.headers.authorization, ws: q.headers["x-lively-workspace"] ?? null });
    if (silent) return;
    r.writeHead(status, { "content-type": "application/json" }); r.end(typeof answer === "string" ? answer : JSON.stringify(answer));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const serve = (a, s = 200) => { answer = a; status = s; seen.length = 0; };
const secret = (name, value, over) => ({ name, value, type: "env", auto: true, ...over });
const leased = (...secrets) => ({ secrets, unreadable: [] });

//  샌드박스의 홈은 box_ 로 시작한다.
const home = path.join(root, "box_kim"), bare = path.join(root, "bare"), tmp = path.join(root, "tmp"), bin = path.join(root, "bin");
for (const h of [home, bare]) { fs.mkdirSync(path.join(h, ".lively"), { recursive: true }); fs.writeFileSync(path.join(h, ".lively/gateway-url"), BASE); }
fs.writeFileSync(path.join(home, ".lively/token"), "lvk_test\n"); fs.mkdirSync(tmp);
//  sandbox 모드는 이 파일이 세운 127.0.0.1 서버와 임시 폴더(TEMP) 안의 실행 파일에만 닿는다.
const envOf = (over = {}) => ({ ...process.env, ...sandboxEnv({ home, tmp }), TEMP: root, LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LVLY_TENANT_SLUG: "", LIVELY_ENV_NAMES: "", LIVELY_APP_ID: "", ...over });
const run = (cmd, args, { env = {}, input = "", during, detached } = {}) => new Promise((done) => {
  const c = spawn(cmd, args, { env: envOf(env), stdio: ["pipe", "pipe", "pipe"], detached });
  let out = "", err = ""; c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; });
  c.stdin.on("error", () => {}); c.stdin.end(input);
  c.on("close", (code) => done({ code, out, err, pid: c.pid })); during?.(c, () => out);
});
const load = (env, pid = process.pid) => run(process.execPath, [HELPER, "export", String(pid)], { env });
/** 셸이 그 줄들을 읽은 뒤의 환경 — 제품의 껍데기와 같은 eval 이다. */
const evaluated = (lines) => JSON.parse(spawnSync("sh", ["-c", 'eval "$1"; exec "$2" -p "JSON.stringify(process.env)"', "x", lines, process.execPath], { encoding: "utf8", env: { PATH: process.env.PATH } }).stdout);
const lines = (s) => s.trim().split("\n").filter(Boolean).length;
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
const until = async (f) => { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail("기다린 일이 일어나지 않았다"); };

try {
  // ── 세션이 뜰 때 ──
  {
    const mark = path.join(root, "ran"), values = { Q: `it's "x"`, CMD: `$(touch ${mark}) \`touch ${mark}\` $HOME`, NL: "첫 줄\n둘째 줄", TAIL: "끝 빈칸  ", DASH: "-n \\n %s" };
    serve(leased(...Object.entries(values).map(([k, v]) => secret(k, v)), secret("OPENAI_API_KEY", "sk", { auto: false }), secret("A;touch " + mark, "x"), secret("BAD", "a\0b")));
    const r = await load({ LVLY_TENANT_SLUG: "acme" }), env = evaluated(r.out);
    assert.deepEqual([r.code, r.err], [0, ""]);
    for (const [k, v] of Object.entries(values)) assert.equal(env[k], v, k);
    assert.equal(fs.existsSync(mark), false, "값이나 이름이 명령으로 실행됐다");
    ok("E1 셸이 읽은 값이 글자 그대로다. 아무것도 실행되지 않는다");
    assert.deepEqual([env.OPENAI_API_KEY, env.BAD, env.LIVELY_ENV_NAMES], [undefined, undefined, Object.keys(values).join(",")]);
    ok("E2 AI 계정과 겹치는 이름과 이상한 답은 빠지고, 넣은 이름을 적어 둔다");
    assert.deepEqual(seen, [{ key: "POST /api/ui/me/session-secret/lease", auth: "Bearer lvk_test", ws: "acme" }]);
    ok("E6 이 홈의 열쇠로, 이 셸의 워크스페이스에 묻는다");
  }
  serve(leased());
  { const r = await load(); assert.deepEqual([r.code, r.out, r.err, fs.existsSync(path.join(home, ".aws"))], [0, "", "", false]); }
  ok("E3 저장한 것이 없으면 찍는 것도 말도 없다");
  {
    const said = {}, closed = http.createServer(); await new Promise((r) => closed.listen(0, "127.0.0.1", r));
    fs.cpSync(home, path.join(root, "far"), { recursive: true }); fs.writeFileSync(path.join(root, "far/.lively/gateway-url"), `http://127.0.0.1:${closed.address().port}`);
    await new Promise((r) => closed.close(r));
    for (const [name, a, s, env] of [["거절", {}, 403], ["열쇠가 끝남", {}, 401], ["옛 서버", {}, 404], ["고장", "x", 500], ["JSON 아님", "<html>", 200], ["모양이 다름", { secrets: "x" }, 200], ["빈 답", {}, 200],
      ["안 닿음", {}, 200, { HOME: path.join(root, "far") }], ["열쇠 없음", {}, 200, { HOME: bare }]]) {
      serve(a, s); const r = await load(env); said[name] = r.err;
      assert.deepEqual([r.code, r.out, lines(r.err)], [0, "", 1], `${name}: ${JSON.stringify(r)}`);
    }
    assert.equal(seen.length, 0, "열쇠가 없으면 묻지 않는다");
    assert.equal(new Set([said["거절"], said["옛 서버"], said["고장"]]).size, 3, "까닭이 서로 다른 말이다");
    silent = true; const from = Date.now(), r = await load(); silent = false;
    assert.deepEqual([r.code, r.out, lines(r.err)], [0, "", 1]); assert.ok(Date.now() - from < 15000, `${Date.now() - from}ms`);
    ok("E4 못 받으면 한 줄로 말하고 종료 코드 0 으로 끝난다. 대답이 없는 서버도 오래 기다리지 않는다");
  }
  {
    serve({ secrets: [secret("GOOD", "v")], unreadable: ["OLD_ONE"] });
    const r = await load();
    assert.deepEqual([evaluated(r.out).GOOD, lines(r.err), r.err.includes("OLD_ONE")], ["v", 1, true]);
    ok("E5 서버가 풀지 못한 이름을 알리고 나머지는 넣는다");
  }
  {
    const conf = path.join(home, ".aws/config"), aws = [{ scope: "", region: "us-east-1" }, { scope: "prod", region: "us-west-2" }];
    serve({ ...leased(), aws }); const none = await load(); assert.deepEqual([none.code, none.out, none.err], [0, "", ""]);
    assert.deepEqual(fs.readFileSync(conf, "utf8").match(/^\[.*|^region.*/gm), ["[profile lively]", "region = us-east-1", "[profile lively-prod]", "region = us-west-2"]);
    serve({ ...leased(secret("A", "v")), aws }); const some = await load(); assert.deepEqual([some.err, evaluated(some.out).A], ["", "v"]);
    ok("E7 회사 AWS 역할이 있으면 이 홈의 AWS 설정에 프로필이 생긴다");
    const far = path.join(root, "box_far"); fs.cpSync(path.join(home, ".lively"), path.join(far, ".lively"), { recursive: true }); fs.mkdirSync(path.join(far, ".aws/config"), { recursive: true });
    for (const [name, bad] of [["적을 자리가 폴더다", aws], ["모양이 다르다", "x"]]) {
      serve({ ...leased(secret("A", "v")), aws: bad }); const r = await load({ HOME: far });
      assert.deepEqual([r.code, evaluated(r.out).A, lines(r.err), r.err.includes("AWS")], [0, "v", 1, true], name);
    }
    ok("E8 AWS 프로필을 적지 못해도 비밀값은 들어가고, 까닭을 한 줄로 알린다");
  }

  // ── 파일 종류 ──
  {
    serve(leased(secret("KEY_FILE", "첫 줄\n둘째 줄", { type: "file" }), secret("ENDS", "x\n", { type: "file" }), secret("PLAIN", "p")));
    const r = await load(), env = evaluated(r.out), dir = path.dirname(env.KEY_FILE); made.add(dir);
    assert.deepEqual([r.code, r.err, env.PLAIN, path.dirname(env.ENDS)], [0, "", "p", dir]);
    assert.deepEqual([fs.readFileSync(env.KEY_FILE, "utf8"), fs.readFileSync(env.ENDS, "utf8")], ["첫 줄\n둘째 줄\n", "x\n"]);
    assert.deepEqual([mode(env.KEY_FILE), mode(dir), mode(path.dirname(dir))], ["600", "700", "700"]);
    assert.ok(dir.startsWith("/dev/shm/"), dir);
    assert.ok(!r.out.includes("둘째 줄"));
    ok("F1 파일은 나만 여는 폴더에 0600 으로 있고, 환경변수에는 그 경로가 든다");
  }
  {
    const uid = process.getuid(), f = [secret("K", "v", { type: "file" }), secret("E", "e")], none = { env: { E: "e" }, dir: null, lost: ["K"] };
    const bad = { "남도 여는 폴더": (p) => { fs.mkdirSync(p); fs.chmodSync(p, 0o755); }, "링크": (p) => { fs.mkdirSync(`${p}-to`, { mode: 0o700 }); fs.symlinkSync(`${p}-to`, p); }, "파일": (p) => fs.writeFileSync(p, "") };
    let i = 0;
    for (const [name, make] of Object.entries(bad)) {
      const base = path.join(root, `bad${i++}`); fs.mkdirSync(base); make(path.join(base, `lively-env-${uid}`));
      assert.deepEqual(placeSecrets(f, process.pid, base), none, name);
    }
    assert.deepEqual(placeSecrets(f, process.pid, path.join(root, "no-such")), none, "자리가 없다");
    //  너무 긴 이름은 폴더를 만든 뒤 둘째 파일에서 실패한다 — 메모리가 가득 찬 것과 같은 때다.
    const full = path.join(root, "full"), long = "L".repeat(300); fs.mkdirSync(full);
    assert.deepEqual(placeSecrets([...f, secret(long, "v", { type: "file" })], process.pid, full), { ...none, lost: ["K", long] });
    assert.deepEqual(fs.readdirSync(path.join(full, `lively-env-${uid}`)), [], "쓰다 만 폴더가 남았다");
    ok("F2 믿을 수 없는 자리에는 두지 않는다. 파일을 두지 못하면 그 이름만 알리고 환경변수는 넣는다");
  }
  {
    const base = path.join(root, "prune"), uid = process.getuid(); fs.mkdirSync(base);
    const f = [secret("K", "v", { type: "file" })], dead = spawnSync(process.execPath, ["-e", ""]).pid;
    const old = placeSecrets(f, dead, base).dir, live = placeSecrets(f, process.pid, base).dir;
    const shelf = path.join(base, `lively-env-${uid}`), far = path.join(shelf, "s-far"), young = path.join(shelf, "s-young");
    for (const d of [far, young]) fs.mkdirSync(d); fs.writeFileSync(path.join(far, ".owner"), `${dead} pid:[1]`);
    const now = placeSecrets(f, process.pid, base).dir;
    assert.deepEqual(fs.readdirSync(shelf).sort(), [live, far, young, now].map((d) => path.basename(d)).sort());
    assert.equal(fs.existsSync(old), false);
    ok("F3 쓰던 프로세스가 끝난 폴더만 지운다");
  }

  // ── lively env ──
  /** 그 프로세스가 비밀값 파일을 두고 있는 폴더. */
  const kept = (pid) => [`/dev/shm/lively-env-${process.getuid()}`].flatMap((d) => { try { return fs.readdirSync(d).map((n) => path.join(d, n)); } catch { return []; } })
    .filter((d) => { try { return fs.readFileSync(path.join(d, ".owner"), "utf8").startsWith(`${pid} `); } catch { return false; } });
  /** 어떻게 끝나든 파일을 남기지 않는다. */
  const cli = async (args, o) => { const r = await run(process.execPath, [CLI, "env", ...args], o); assert.deepEqual(kept(r.pid), [], `파일이 남았다: ${args}`); return r; };
  {
    serve({ secrets: [{ name: "NPM_TOKEN", type: "env", auto: true }, { name: "GCP_KEY", type: "file", auto: true }, { name: "OPENAI_API_KEY", type: "env", auto: false }] });
    const r = await cli([]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.trim().split("\n").map((l) => l.split("\t").slice(0, 2)), [["NPM_TOKEN", "환경변수"], ["GCP_KEY", "파일"], ["OPENAI_API_KEY", "환경변수"]]);
    assert.deepEqual(r.out.trim().split("\n").map((l) => l.includes("AI 계정")), [false, false, true]);
    assert.deepEqual(seen.map((s) => s.key), ["GET /api/ui/me/session-secrets"], "값을 받지 않는다");
    serve({ secrets: [] }); const none = await cli([]); assert.deepEqual([none.code, none.out, lines(none.err)], [0, "", 1]);
    ok("C1 인자가 없으면 이름과 종류만 보인다");
  }
  const probe = writeStubBin(bin, "probe", `
import fs from "node:fs";
const [what, ...rest] = process.argv.slice(2), f = process.env.KEY_FILE;
if (what === "show") { const input = fs.readFileSync(0, "utf8"); process.stdout.write(JSON.stringify({ rest, input, env: process.env, file: f && fs.readFileSync(f, "utf8"), at: f })); process.exit(7); }
if (what === "die") process.kill(process.pid, "SIGKILL");
if (what === "wait") { process.on("SIGTERM", () => process.exit(5)); process.on("SIGHUP", () => process.exit(6)); process.stdout.write("ready"); setTimeout(() => process.exit(99), 20000); }
if (what === "plain") { process.stdout.write("ready"); setTimeout(() => process.exit(99), 20000); }`);
  const mine = leased(secret("NPM_TOKEN", "it's"), secret("KEY_FILE", "k", { type: "file" }), secret("OPENAI_API_KEY", "sk", { auto: false }));
  {
    serve(mine);
    const r = await cli(["--", probe, "show", "a  b", "--", "-x"], { input: "표준 입력", env: { NPM_TOKEN: "old", GONE: "old", MINE: "mine", LIVELY_ENV_NAMES: "NPM_TOKEN,GONE" } }), got = JSON.parse(r.out);
    assert.deepEqual([r.code, r.err, got.rest, got.input], [7, "", ["a  b", "--", "-x"], "표준 입력"]);
    assert.deepEqual([got.env.NPM_TOKEN, got.env.OPENAI_API_KEY, got.file], ["it's", "sk", "k\n"]);
    assert.equal(fs.existsSync(got.at), false, "명령이 끝났는데 파일이 남았다");
    ok("C2 새로 받은 값이 그 명령에 들어가고, 인자와 표준 입력과 종료 코드가 그대로다. 끝나면 파일이 없다");
    assert.deepEqual([got.env.GONE, got.env.MINE, got.env.LIVELY_ENV_NAMES], [undefined, "mine", "NPM_TOKEN,OPENAI_API_KEY,KEY_FILE"]);
    ok("C3 서버에서 지운 이름은 걷어 내고, 이 셸의 다른 이름은 그대로 둔다");
  }
  for (const args of [["--"], ["npm", "publish"], ["-x"]]) {
    serve(mine); const r = await cli(args);
    assert.deepEqual([r.code, r.err.includes("lively env --") || r.out.includes("lively env --"), seen], [2, true, []], args.join(" "));
  }
  ok("C4 명령이 없으면 쓰는 법을 알리고 실패한다");
  for (const [a, s] of [[{}, 500], [{}, 403], [{ secrets: null }, 200]]) {
    serve(a, s); const r = await cli(["--", probe, "show"]);
    assert.deepEqual([r.code === 0, r.out], [false, ""], `${s}`); assert.ok(r.err.trim());
  }
  ok("C5 비밀값을 못 받으면 명령을 돌리지 않는다");
  {
    serve(mine);
    const plain = path.join(root, "not-exec"); fs.writeFileSync(plain, "x");
    assert.equal((await cli(["--", path.join(root, "no-such")])).code, 127);
    assert.equal((await cli(["--", plain])).code, 126);
    assert.equal((await cli(["--", probe, "die"])).code, 137);
    const ready = (send) => async (c, out) => { await until(() => out() === "ready"); held.push(kept(c.pid).length); send(c); }, held = [];
    for (const [signal, code] of [["SIGTERM", 5], ["SIGHUP", 6]]) assert.equal((await cli(["--", probe, "wait"], { during: ready((c) => c.kill(signal)) })).code, code, signal);
    //  터미널의 Ctrl+C 는 앞에 선 프로세스 묶음 전체에 간다.
    assert.equal((await cli(["--", probe, "plain"], { detached: true, during: ready((c) => process.kill(-c.pid, "SIGINT")) })).code, 130);
    assert.deepEqual(held, [1, 1, 1], "★ 배선 — 도는 동안에는 폴더가 보여야 한다");
    ok("C6 없는 명령 · 못 여는 명령 · 신호로 끝난 명령이 셸과 같은 종료 코드로 끝나고, 어느 쪽이든 파일이 남지 않는다");
  }
  console.log(`\nlively-env: ${pass} passed`);
} finally { server.closeAllConnections(); server.close(); }
