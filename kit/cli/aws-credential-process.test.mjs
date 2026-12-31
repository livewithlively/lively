#!/usr/bin/env node
// 샌드박스의 AWS 프로필(#6813) — 진짜 파일 · 진짜 셸과 가짜 게이트웨이로 돌린다.
//  실행: node kit/cli/aws-credential-process.test.mjs
//
//  사양(«상태 × 기대»):
//   프로필을 적기(addProfiles)
//    P1  AWS 설정이 없다                            → 폴더 0700 · 파일 0600 · 프로필 하나
//    P2  다른 프로필이 있다(끝 줄바꿈 없음 · CRLF · UTF-8 이 아닌 글자)  → 있던 바이트와 권한은 그대로, 뒤에 덧붙는다
//    P3  같은 이름의 프로필이 있다(따옴표나 빈칸이 섞인 머리 · 열쇠 파일에만 있는 것) · 두 번째 세션  → 파일을 건드리지 않는다
//    P4  구분 이름이 여럿이고 일부만 있다                 → 없는 것만 덧붙는다
//    P5  이상한 구분 이름 · 리전(줄바꿈 · 빈칸 · 셸 글자 · 빈 글 · 글이 아님)  → 그것만 빠진다. 남는 것이 없으면 파일도 없다
//    P6  설정이 링크다 / 가리키는 파일이 없는 링크다         → 링크는 남고 가리키는 파일에 적힌다 / 던진다. 링크도 그 자리도 그대로다
//    P7  여러 세션이 함께 뜬다                         → 같은 이름이 둘이 되지 않는다
//    P8  적을 수 없다(폴더가 자리를 차지 · 권한 · 쓰다가 자리가 다 찼다)  → 던진다. 있던 설정은 그대로고 쓰다 만 파일이 남지 않는다
//    P9  홈의 경로에 빈칸이나 셸 글자가 있다                → 적지 않는다
//   자격 받기(프로필이 부르는 명령)
//    H1  받았다                                   → 표준 출력은 AWS 가 정한 JSON 한 줄뿐 · 이 홈의 열쇠 · 이 셸의 워크스페이스 · 그 구분 이름 · 30분짜리
//    H2  역할이 없다 · AWS 가 거절 · 이상한 답 · 안 닿음 · 열쇠 없음 · 열쇠가 끝남  → 실패 · 표준 출력은 비고 · 까닭 한 줄(서버가 말한 까닭이 있으면 그것)
//    H3  앱 세션이다                                → 실패 · 서버를 부르지 않는다
//    H4  적힌 줄을 셸로 부르거나 낱말로 갈라 부른다(SDK 마다 다르다)   → 둘 다 받는다
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";
import { addProfiles } from "./aws-credential-process.mjs";

//  프로필은 리눅스 샌드박스의 홈에만 적는다.
if (process.platform !== "linux") { console.log("skip  리눅스 샌드박스의 것이다"); process.exit(0); }

let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const HERE = path.dirname(fileURLToPath(import.meta.url)), HELPER = path.join(HERE, "aws-credential-process.mjs");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lively-aws-test-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
let n = 0; const newHome = (name = `box_${++n}`) => { const h = path.join(root, name); fs.mkdirSync(h, { recursive: true }); return h; };
const confOf = (h) => path.join(h, ".aws/config"), read = (h) => fs.readFileSync(confOf(h), "latin1");
const give = (h, body, mode = 0o600) => { fs.mkdirSync(path.dirname(confOf(h)), { recursive: true }); fs.writeFileSync(confOf(h), body); fs.chmodSync(confOf(h), mode); };
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8), files = (h) => fs.readdirSync(path.join(h, ".aws"));
const role = (scope = "", region = "ap-northeast-2") => ({ scope, region });
const NOTE = "# Lively added this for the company AWS role. Your edits are kept.\n";
const block = (h, scope = "", region = "ap-northeast-2") => `[profile lively${scope && `-${scope}`}]\ncredential_process = node ${h}/.lively/lib/aws-credential-process.mjs${scope && ` ${scope}`}\nregion = ${region}\n`;

{
  const h = newHome(); addProfiles([role()], h);
  assert.deepEqual([read(h), mode(confOf(h)), mode(path.dirname(confOf(h))), files(h)], [NOTE + block(h), "600", "700", ["config"]]);
  ok("P1 설정이 없으면 나만 여는 폴더에 프로필 하나를 적는다");
}
for (const [name, body, gap, m] of [
  ["끝 줄바꿈 없음", "[default]\nregion = us-east-1", "\n\n", 0o644], ["끝 줄바꿈 있음", "[profile mine]\nregion = us-east-1\n", "\n", 0o600],
  ["CRLF", "[default]\r\nregion = us-east-1\r\n", "\n", 0o640], ["UTF-8 아님", Buffer.from([0x23, 0xff, 0xfe, 0x80, 0x0a]), "\n", 0o600], ["빈 파일", "", "", 0o600],
]) {
  const h = newHome(); give(h, body, m); addProfiles([role()], h);
  assert.deepEqual([read(h), mode(confOf(h)), files(h)], [Buffer.from(body).toString("latin1") + gap + NOTE + block(h), m.toString(8), ["config"]], name);
}
ok("P2 있던 글자와 권한은 그대로 두고 뒤에 덧붙인다");
for (const head of ["[profile lively]", '[profile "lively"]', "[ profile  lively ]", "  [profile lively] # 내 것", "[default]\r\n[profile lively]\r"]) {
  const h = newHome(); give(h, `${head}\nregion = eu-west-1\n`); const was = fs.statSync(confOf(h), { bigint: true }); addProfiles([role()], h);
  const now = fs.statSync(confOf(h), { bigint: true }); assert.deepEqual([read(h).includes("credential_process"), now.ino, now.mtimeNs], [false, was.ino, was.mtimeNs], head);
}
{
  const h = newHome(); addProfiles([role(), role("prod")], h);
  fs.writeFileSync(confOf(h), read(h).replace("region = ap-northeast-2", "region = eu-west-1\noutput = json")); const was = read(h), ino = fs.statSync(confOf(h)).ino;
  addProfiles([role(), role("prod")], h); assert.deepEqual([read(h), fs.statSync(confOf(h)).ino], [was, ino]);
}
{
  const h = newHome(), keys = path.join(h, ".aws/credentials"); fs.mkdirSync(path.dirname(keys)); fs.writeFileSync(keys, "[lively]\naws_access_key_id = x\n[ 'lively-dev' ]\n[profile lively-prod]\n");
  addProfiles([role(), role("dev")], h); assert.deepEqual(files(h), ["credentials"]);
  addProfiles([role(), role("dev"), role("prod")], h); assert.equal(read(h), NOTE + block(h, "prod"));
}
ok("P3 같은 이름이 있으면 파일을 건드리지 않는다. 적은 뒤에 사람이 고친 것도 남는다");
{
  //  주석으로 끈 것과 비슷한 이름은 «있는 것» 이 아니다.
  const h = newHome(), had = "# [profile lively]\n[lively]\nregion = x\n[profile lively-prod]\nregion = x\n[profile lively-dev2]\nregion = x\n"; give(h, had);
  addProfiles([role(), role("prod"), role("dev", "us-gov-west-1"), role("a:b_c.d")], h);
  assert.equal(read(h), `${had}\n${NOTE}${block(h)}\n${block(h, "dev", "us-gov-west-1")}\n${block(h, "a:b_c.d")}`);
  ok("P4 없는 것만 덧붙인다");
}
{
  const bad = [null, {}, role("a b"), role("a\n[default]"), role("$(id)"), role("a;id"), role("a]"), role(3), role("", ""), role("", "us east"), role("", "x\ncredential_process = id"), role("", 3), { scope: "x" }, { region: "us-east-1" }];
  const h = newHome(); addProfiles(bad, h); assert.equal(fs.existsSync(path.join(h, ".aws")), false);
  addProfiles([...bad, role("ok")], h); assert.equal(read(h), NOTE + block(h, "ok"));
  ok("P5 설정 파일이나 셸을 깨는 이름과 리전은 빠진다. 남는 것이 없으면 파일을 만들지 않는다");
}
{
  const h = newHome(), dot = path.join(h, "dotfiles"); fs.mkdirSync(dot); fs.mkdirSync(path.join(h, ".aws")); fs.writeFileSync(path.join(dot, "aws"), "[default]\n"); fs.symlinkSync("../dotfiles/aws", confOf(h));
  addProfiles([role()], h);
  assert.deepEqual([fs.readlinkSync(confOf(h)), fs.readFileSync(path.join(dot, "aws"), "latin1"), fs.readdirSync(dot)], ["../dotfiles/aws", `[default]\n\n${NOTE}${block(h)}`, ["aws"]]);
  const g = newHome(); fs.mkdirSync(path.join(g, ".aws")); fs.symlinkSync("../dotfiles/aws", confOf(g));
  assert.throws(() => addProfiles([role()], g), /가리키는 파일이 없습니다/); assert.deepEqual([fs.readlinkSync(confOf(g)), files(g), fs.readdirSync(g)], ["../dotfiles/aws", ["config"], [".aws"]]);
  ok("P6 설정이 링크면 링크를 두고 가리키는 파일에 적는다. 가리키는 파일이 없으면 던지고 링크를 남긴다");
}
{
  const go = `import(${JSON.stringify(HELPER)}).then((m) => { while (Date.now() < +process.argv[1]) ; m.addProfiles([{ scope: "", region: "us-east-1" }], process.argv[2]); })`;
  for (const had of [null, "[default]\nregion = us-east-1\n"]) {
    const h = newHome(); if (had) give(h, had); const at = Date.now() + 1500;
    const codes = await Promise.all(Array.from({ length: 6 }, () => new Promise((done) => execFile(process.execPath, ["-e", go, String(at), h], (e) => done(e?.code ?? 0)))));
    assert.deepEqual([codes, read(h).split("[profile lively]").length - 1, read(h).startsWith(had ?? NOTE), files(h)], [[0, 0, 0, 0, 0, 0], 1, true, ["config"]]);
  }
  ok("P7 여러 세션이 함께 떠도 프로필은 하나다");
}
{
  const h = newHome(); fs.mkdirSync(confOf(h), { recursive: true }); assert.throws(() => addProfiles([role()], h), /EISDIR/); assert.deepEqual(files(h), ["config"]);
  const f = newHome(); fs.writeFileSync(path.join(f, ".aws"), ""); assert.throws(() => addProfiles([role()], f)); assert.equal(fs.readFileSync(path.join(f, ".aws"), "utf8"), "");
  if (process.getuid() !== 0) { const l = newHome(); give(l, "[default]\n"); fs.chmodSync(path.join(l, ".aws"), 0o500); assert.throws(() => addProfiles([role()], l), /EACCES/); fs.chmodSync(path.join(l, ".aws"), 0o700); assert.deepEqual([read(l), files(l)], ["[default]\n", ["config"]]); }
  // sh에 따라 4,096블록은 2~4MiB다. V8 기록은 남기고 4,400,010바이트 이상의 설정 파일만 쓰다 끊는다.
  const d = newHome(), had = `[default]\n${"# x\n".repeat(1_100_000)}`; give(d, had);
  const cut = await new Promise((done) => execFile("sh", ["-c", 'ulimit -f 4096 && exec "$0" -e "$1" "$2"', process.execPath, `import(${JSON.stringify(HELPER)}).then((m) => m.addProfiles([{ scope: "", region: "us-east-1" }], process.argv[1])).catch((e) => { console.log(e.code); })`, d], (_e, out) => done(out.trim())));
  assert.deepEqual([cut, read(d) === had, files(d)], ["EFBIG", true, ["config"]]);
  ok("P8 적을 수 없으면 던지고, 있던 것도 자리도 그대로다");
}
{
  // P8의 실제 제한과 별도로, 수집기가 켜진 본 프로세스에서 같은 정리 분기를 확인한다.
  const h = newHome(), had = `[default]\n${"# x\n".repeat(600)}`; give(h, had);
  const write = fs.writeFileSync;
  const full = Object.assign(new Error("시험용 저장 공간 부족"), { code: "ENOSPC" });
  try {
    fs.writeFileSync = (file, bytes, opts) => {
      assert.ok(file.startsWith(confOf(h) + ".") && bytes.length > 512);
      write(file, bytes.subarray(0, 512), opts);
      throw full;
    };
    syncBuiltinESMExports();
    assert.throws(() => addProfiles([role()], h), error => error === full);
  } finally {
    fs.writeFileSync = write;
    syncBuiltinESMExports();
  }
  assert.deepEqual([read(h), files(h)], [had, ["config"]]);
  ok("P8a 임시 파일을 일부 쓴 뒤 공간이 부족하면 임시 파일만 치우고 처음 오류를 전한다");
}
for (const name of ["box a", "box_$(id)", "box_a;b", "box_'q"]) { const h = newHome(name); addProfiles([role()], h); assert.equal(fs.existsSync(path.join(h, ".aws")), false, name); }
ok("P9 홈의 경로가 셸의 낱말 하나가 아니면 적지 않는다");

// ── 자격 받기 ──
let answer = {}, status = 200; const seen = [];
const server = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }); q.on("end", () => {
  seen.push({ key: `${q.method} ${q.url}`, auth: q.headers.authorization, ws: q.headers["x-lively-workspace"] ?? null, body: JSON.parse(b || "null") });
  r.writeHead(status, { "content-type": "application/json" }); r.end(typeof answer === "string" ? answer : JSON.stringify(answer));
}); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const serve = (a, s = 200) => { answer = a; status = s; seen.length = 0; };
//  설치된 홈과 같은 자리 — 한 폴더에 나란히 있다.
const home = newHome("box_kim"), lib = path.join(home, ".lively/lib"), tmp = path.join(root, "tmp"); fs.mkdirSync(lib, { recursive: true }); fs.mkdirSync(tmp);
for (const [from, to] of [["aws-credential-process.mjs"], ["lively-credential.mjs"], ["../setup/host-effects.mjs", "host-effects.mjs"]]) fs.copyFileSync(path.join(HERE, from), path.join(lib, to ?? from));
fs.writeFileSync(path.join(home, ".lively/token"), "lvk_test\n"); fs.writeFileSync(path.join(home, ".lively/gateway-url"), `http://127.0.0.1:${server.address().port}`);
const bare = newHome("box_bare"); fs.cpSync(path.join(home, ".lively"), path.join(bare, ".lively"), { recursive: true }); fs.rmSync(path.join(bare, ".lively/token"));
const run = (cmd, args, env = {}) => new Promise((done) => {
  const c = spawn(cmd, args, { env: { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, ...sandboxEnv({ home, tmp }), TEMP: root, LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = ""; c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; }); c.on("close", (code) => done({ code, out, err }));
});
const ask = (args = [], env) => run(process.execPath, [path.join(lib, "aws-credential-process.mjs"), ...args], env);
const CREDS = JSON.stringify({ Version: 1, AccessKeyId: "id", SecretAccessKey: "k", SessionToken: "t", Expiration: "2030-01-01T00:00:00Z" });
try {
  serve({ credential_process_json: CREDS, role_arn: "arn", region: "us-east-1" });
  assert.deepEqual(await ask([], { LVLY_TENANT_SLUG: "acme" }), { code: 0, out: `${CREDS}\n`, err: "" });
  assert.deepEqual(await ask(["prod"]), { code: 0, out: `${CREDS}\n`, err: "" });
  const call = { key: "POST /api/ui/me/aws-credentials", auth: "Bearer lvk_test" };
  assert.deepEqual(seen, [{ ...call, ws: "acme", body: { duration_seconds: 1800 } }, { ...call, ws: null, body: { duration_seconds: 1800, scope_key: "prod" } }]);
  ok("H1 표준 출력에는 AWS 가 정한 JSON 만 있고, 이 홈의 열쇠로 그 구분 이름을 묻는다");

  const lines = (s) => s.split("\n").filter(Boolean).length;
  for (const [name, a, s, why, env] of [["역할이 없다", { error: "AWS role 미등록" }, 404, /AWS role 미등록/], ["AWS 가 거절", { error: "STS AssumeRole 실패(AccessDenied)" }, 502, /AccessDenied/], ["거절", { error: "막힘" }, 403, /막힘/], ["열쇠가 끝났다", { error: "unauthenticated" }, 401, /세션을 새로 열어 주세요/],
    ["까닭 없는 고장", "<html>", 500, /서버에 닿지 못했습니다/], ["이상한 답", { credential_process_json: { a: 1 } }, 200, /받지 못했습니다/], ["JSON 아님", "x", 200, /받지 못했습니다/], ["열쇠 없음", {}, 200, /열쇠가 없거나/, { HOME: bare }]]) {
    serve(a, s); const r = await ask([], env);
    assert.deepEqual([r.code, r.out, lines(r.err), why.test(r.err)], [1, "", 1, true], `${name}: ${JSON.stringify(r)}`);
  }
  assert.equal(seen.length, 0, "열쇠가 없으면 묻지 않는다");
  ok("H2 못 받으면 실패하고, 표준 출력은 비고, 서버가 말한 까닭을 한 줄로 전한다");

  serve({ credential_process_json: CREDS }); const app = await ask([], { LIVELY_APP_ID: "sales" });
  assert.deepEqual([app.code, app.out, /이 앱의 도구만 쓰는 대화/.test(app.err), seen], [1, "", true, []]);
  ok("H3 앱 세션에서는 서버를 부르지 않고 실패한다");

  addProfiles([role(), role("prod")], home);
  const cmds = [...read(home).matchAll(/^credential_process = (.+)$/gm)].map((m) => m[1]); assert.equal(cmds.length, 2);
  serve({ credential_process_json: CREDS });
  for (const c of cmds) for (const [cmd, args] of [["sh", ["-c", c]], [c.split(" ")[0], c.split(" ").slice(1)]]) assert.deepEqual(await run(cmd, args), { code: 0, out: `${CREDS}\n`, err: "" }, c);
  assert.deepEqual(seen.map((s) => s.body.scope_key), [undefined, undefined, "prod", "prod"]);
  ok("H4 적힌 줄을 셸로 부르든 낱말로 갈라 부르든 자격을 받는다");
  console.log(`\naws-credential-process: ${pass} passed`);
} finally { server.closeAllConnections(); server.close(); }
