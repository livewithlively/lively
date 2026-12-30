// #4695 T5 — 하네스 종료 규칙 세션의 런처(catalog LAUNCH_STOP_SH — 상민님 2026-10-15 ①②③)를 **진짜 셸로** 돌려 본다.
//  ① 한동안 돌던 하네스가 죽으면 셸 없이 끝낸다(tmux 가 끝나야 컨테이너가 걷힌다 — 셸이 붙잡으면 예약 1GB 가 남는다)
//  ② 이어 열기가 기동 직후(20초 안) 죽으면 이어 열기 인자를 빼고 새 대화로 한 번 더(없는 대화 id 는 claude·codex 모두 exit 1 — T2 §4)
//  ③ 새 대화로도 곧바로 죽으면(로그인 만료·실행 파일 없음) 종전처럼 안내 + 셸(사람이 원인을 읽고 고칠 자리 — #1516)
//  틀리면 티가 크다:
//   🔴 ①을 놓치면 — 돌다 죽은 세션이 셸로 남아 tmux·컨테이너를 붙잡는다(이 규칙의 목적이 깨진다).
//   🔴 ②의 인자 빼기가 한 칸 어긋나면 — 모델 플래그를 잃거나(--model 이 빠짐) 대화 id 가 남아 또 죽는다.
//   🔴 시계를 못 읽을 때 ①로 떨어지면 — 로그인 만료로 즉사한 세션이 안내도 없이 사라진다.
//  관측: 가짜 하네스가 찍는 «ARGS:» 줄(무엇으로 몇 번 불렸나) · 폴백 셸만 실행하는 표식(SHELL_ALIVE) · 종료코드.
import { strict as assert } from "node:assert";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, rmSync, openSync, closeSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessLaunchArgv, STOP_RULE_HARNESSES } from "./catalog.js";

const dir = mkdtempSync(join(tmpdir(), "launch-stop-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
/** 가짜 하네스 — 받은 인자를 찍고, 이어 열기(--resume)면 resumeRc 로, 아니면 sleep 뒤 rc 로 끝난다. 외부 명령은 sleep 하나뿐이다. */
function fakeHarness(name: string, o: { resumeRc: number; rc: number; sleep?: number }): string {
  const f = join(dir, name);
  writeFileSync(f, [
    "#!/bin/sh",
    'echo "ARGS:$*"',
    `case " $* " in *" --resume "*) exit ${o.resumeRc};; esac`,
    ...(o.sleep ? [`sleep ${o.sleep}`] : []),
    `exit ${o.rc}`,
  ].join("\n") + "\n");
  chmodSync(f, 0o755);
  return f;
}
const ALIVE = "echo SHELL_ALIVE\n";   // 폴백 셸이 떴을 때만 실행된다
//  ⚠ #4783 — 런처는 하네스가 끝나면 **이 세션의 자격으로 게이트웨이에 보고한다**(report). 시험을 세션 안(웹 터미널)에서 돌리면 부모의
//   LIVELY_SESSION_ID·LIVELY_TOKEN 이 그대로 물려 와서 **이 시험을 돌린 세션 자신을 «끝남» 으로 적는다**. 그래서 세션 env 를 걷고,
//   HOME 도 빈 자리로 둔다(~/.lively/gateway-url · 세션 토큰 파일을 실제 것으로 읽지 않게). 보고를 보는 시험은 가짜 curl 로 따로 준다.
//   tmux 판도 물려주지 않는다 — 런처가 판의 글을 읽으므로(#6999 login_lost) 시험을 돌린 세션의 화면이 결과를 바꾼다.
const SESSION_ENV = new Set(["LIVELY_SESSION_ID", "LIVELY_TOKEN", "LIVELY_GATEWAY_URL", "LVLY_TENANT_SLUG", "TMUX", "TMUX_PANE"]);
const BASE_ENV: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => !SESSION_ENV.has(k) && v !== undefined)) as Record<string, string>;
const HOME0 = join(dir, "home0");
mkdirSync(HOME0, { recursive: true });
function run(argv: string[], env: Record<string, string> = {}): { out: string; code: number | null } {
  const stdin = join(dir, `stdin-${Math.random().toString(36).slice(2)}`);
  writeFileSync(stdin, ALIVE);
  const fd = openSync(stdin, "r");
  try {
    const r = spawnSync(argv[0], argv.slice(1), {
      stdio: [fd, "pipe", "pipe"], encoding: "utf8", timeout: 30_000,
      env: { ...BASE_ENV, HOME: HOME0, SHELL: "/bin/sh", ENV: "", ...env } as NodeJS.ProcessEnv,
    });
    assert.ok(!r.error && r.status !== null, `[배선] 런처가 실제로 실행됐다 — ${r.error?.message ?? r.signal ?? ""}`);
    return { out: (r.stdout || "") + (r.stderr || ""), code: r.status };
  } finally { closeSync(fd); }
}
const argsLines = (out: string): string[] => out.split("\n").filter((l) => l.startsWith("ARGS:"));
const RETRY = "이어서 열 대화를 찾지 못해 새 대화로 시작합니다.";
const stop = (bin: string, rest: string[], resumeArgc: number, harness = "claude") =>
  harnessLaunchArgv(harness, [bin, ...rest], "linux", { stopRule: true, resumeArgc });

test("L1 정상 종료(rc 0)면 세션이 끝난다 — 셸도 안내도 없다", () => {
  const h = fakeHarness("ok", { resumeRc: 0, rc: 0 });
  const r = run(stop(h, ["--resume", "c-1"], 2));
  assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1"]);
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /SHELL_ALIVE|예기치 않게 종료/);
});
test("L2 ① 한동안 돌던 하네스가 죽으면(기동 시간 > 기준) 셸 없이 끝낸다 — 종료코드는 하네스의 것", () => {
  const h = fakeHarness("died", { resumeRc: 0, rc: 3, sleep: 1 });
  const r = run(stop(h, ["--model", "opus"], 0), { LIVELY_LAUNCH_QUICK_SEC: "0" });
  assert.deepEqual(argsLines(r.out), ["ARGS:--model opus"]);
  assert.equal(r.code, 3);
  assert.doesNotMatch(r.out, /SHELL_ALIVE/, "🔴 셸이 tmux 를 붙잡는다");
  assert.doesNotMatch(r.out, /예기치 않게 종료/);
});
test("L3 ② 이어 열기가 곧바로 죽으면 이어 열기 인자만 빼고(나머지 플래그는 그대로) 새 대화로 한 번 더 띄운다", () => {
  const h = fakeHarness("resume-dead", { resumeRc: 1, rc: 0 });
  const r = run(stop(h, ["--resume", "c-404", "--model", "opus", "--effort", "high"], 2));
  assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-404 --model opus --effort high", "ARGS:--model opus --effort high"]);
  assert.match(r.out, new RegExp(RETRY));
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /SHELL_ALIVE/);
});
test("L3b ② codex 처럼 이어 열기가 서브커맨드 하나(resume <id> = 2칸)여도 같은 자리에서 뺀다", () => {
  const h = fakeHarness("codex-like", { resumeRc: 1, rc: 0 });
  //  codex 이어 열기는 `codex resume <id> <플래그…>` — 가짜 하네스는 --resume 만 알아보므로 첫 칸을 --resume 으로 둔다.
  const r = run(stop(h, ["--resume", "019a-…", "-a", "on-request"], 2, "codex"));
  assert.deepEqual(argsLines(r.out), ["ARGS:--resume 019a-… -a on-request", "ARGS:-a on-request"]);
});
test("L4 ②→③ 새 대화로도 곧바로 죽으면 종전처럼 안내 + 셸(원인을 읽고 고칠 자리)", () => {
  const h = fakeHarness("login-expired", { resumeRc: 1, rc: 1 });
  const r = run(stop(h, ["--resume", "c-1"], 2));
  assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1", "ARGS:"]);
  assert.match(r.out, /예기치 않게 종료/);
  assert.match(r.out, /SHELL_ALIVE/);
});
test("L4b ②→① 새 대화가 한동안 돌다 죽으면 셸 없이 끝낸다", () => {
  //  기준 3초 · 새 대화는 5초 돈다 — 병렬 시험 부하에서 첫 실행(셸 기동)이 1초를 넘긴 실측이 있어 여유를 둔다(run-tests 머리말: 상한을 부하 내성 있게).
  const h = fakeHarness("new-then-died", { resumeRc: 1, rc: 4, sleep: 5 });
  const r = run(stop(h, ["--resume", "c-1"], 2), { LIVELY_LAUNCH_QUICK_SEC: "3" });
  assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1", "ARGS:"]);
  assert.equal(r.code, 4);
  assert.doesNotMatch(r.out, /SHELL_ALIVE/);
});
/** 판에 남은 글을 돌려주는 가짜 tmux. 무엇으로 불렸나를 파일에 적는다. null 이면 tmux 가 실패한다. */
function fakeTmux(name: string, pane: string | null): { env: Record<string, string>; calls: () => string[] } {
  const bin = join(dir, `tmux-${name}`), log = join(bin, "calls");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "pane"), pane ?? "");
  writeFileSync(join(bin, "tmux"), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$1" in capture-pane) ${pane === null ? "exit 1" : `cat '${join(bin, "pane")}'`};; esac\n`);
  chmodSync(join(bin, "tmux"), 0o755);
  return { env: { PATH: `${bin}:${process.env.PATH}`, TMUX_PANE: "%7" }, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}
//  #6999 — 로그인이 끊긴 codex 도 1 로 끝난다. 그때 새 대화로 바꾸면 그것도 죽고, 하던 대화만 화면에서 사라졌다. 글은 codex 0.180.0 에서 실제로 받은 것이다.
test("L12 이어 열기가 로그인 탓에 죽으면 새 대화로 바꾸지 않는다 — 안내 + 셸", () => {
  const h = fakeHarness("login-lost", { resumeRc: 1, rc: 0 });
  for (const [i, text] of [
    "Error loading configuration: Failed to load cloud config bundle (workspace-managed policies).",
    "Error: account/read failed: account/read failed: workspace routing discovery unauthorized (401) (code -32603)",
    "Your access token could not be refreshed. Please log out and sign in again.",
  ].entries()) {
    const t = fakeTmux(`lost-${i}`, `${text}\n`), r = run(stop(h, ["--resume", "c-1", "--model", "m"], 2, "codex"), t.env);
    assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1 --model m"], text);
    assert.doesNotMatch(r.out, new RegExp(RETRY));
    assert.match(r.out, /SHELL_ALIVE/, "사람이 원인을 읽을 자리는 남는다");
    assert.ok(t.calls().some((c) => /^capture-pane .*-t %7/.test(c)), "[배선] 이 판의 글을 읽었다");
  }
});
test("L13 대화를 못 찾아 죽었거나 · 판의 글을 읽을 수 없으면 종전대로 새 대화로 한 번 더 띄운다", () => {
  const h = fakeHarness("not-found", { resumeRc: 1, rc: 0 });
  const envs: Array<[string, Record<string, string>]> = [
    ["못 찾음(codex)", fakeTmux("nf1", "ERROR: No saved session found with ID 01a2f401-3c52-7083-8e77-fe95c8f0c14e.\n").env],   // 대화 번호 안의 401 은 오류가 아니다
    ["못 찾음(claude)", fakeTmux("nf2", "No conversation found with session ID: 1401b\n").env],
    ["빈 화면", fakeTmux("empty", "").env], ["tmux 실패", fakeTmux("fail", null).env], ["판 번호 없음", { TMUX_PANE: "" }],
  ];
  for (const [name, env] of envs) assert.deepEqual(argsLines(run(stop(h, ["--resume", "c-1"], 2, "codex"), env).out), ["ARGS:--resume c-1", "ARGS:"], name);
});
test("L14 새로 연 판이 로그인 탓에 죽은 것은 종전 그대로다 — 한 번만 띄우고 안내 + 셸", () => {
  const h = fakeHarness("login-lost-new", { resumeRc: 0, rc: 1 });
  const r = run(stop(h, ["--model", "m"], 0, "codex"), fakeTmux("new", "Failed to load cloud config bundle\n").env);
  assert.deepEqual(argsLines(r.out), ["ARGS:--model m"]);
  assert.match(r.out, /SHELL_ALIVE/);
});
test("L5 새 대화로 연 세션(이어 열기 인자 0)이 곧바로 죽으면 다시 띄우지 않고 안내 + 셸", () => {
  const h = fakeHarness("new-dead", { resumeRc: 0, rc: 1 });
  const r = run(stop(h, ["--model", "opus"], 0));
  assert.deepEqual(argsLines(r.out), ["ARGS:--model opus"]);
  assert.match(r.out, /SHELL_ALIVE/);
  assert.match(r.out, /예기치 않게 종료/);
});
test("L6 실행 파일이 없으면(127) 이어 열기여도 다시 띄우지 않는다 — 곧바로 «찾지 못했다» 안내 + 셸(«대화를 못 찾았다» 는 틀린 안내다)", () => {
  const r = run(stop(join(dir, "no-such-harness"), ["--resume", "c-1"], 2));
  assert.match(r.out, /PATH 에서 찾지 못했습니다/);
  assert.doesNotMatch(r.out, new RegExp(RETRY));
  assert.match(r.out, /SHELL_ALIVE/);
});
test("L6b 이어 열기가 곧바로 죽어도 종료코드가 1 이 아니면(137 메모리 부족 · 143 신호) 새 대화로 열지 않는다 — 안내 + 셸", () => {
  for (const rc of [137, 143, 2]) {
    const h = fakeHarness(`resume-killed-${rc}`, { resumeRc: rc, rc: 0 });
    const r = run(stop(h, ["--resume", "c-1"], 2));
    assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1"], `rc=${rc}`);
    assert.doesNotMatch(r.out, new RegExp(RETRY), `rc=${rc}`);
    assert.match(r.out, /SHELL_ALIVE/, `rc=${rc}`);
  }
});
test("L7 시계(date)를 못 읽으면 종전 런처처럼 군다 — 다시 띄우지도, 조용히 끝내지도 않는다(안내 + 셸)", () => {
  const h = fakeHarness("noclock", { resumeRc: 1, rc: 1 });
  const argv = stop(h, ["--resume", "c-1"], 2);
  //  PATH 를 비워 date 를 못 찾게 한다(sh·가짜 하네스는 절대경로로 부른다).
  const r = run(["/bin/sh", ...argv.slice(1)], { PATH: join(dir, "empty-path") });
  assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1"], "🔴 시계 없이 ②로 가면 근거 없이 대화를 버린다");
  assert.match(r.out, /SHELL_ALIVE/);
});
test("L8 이어 열기 인자 수가 깨졌으면(숫자 아님·빈 값) 0 으로 본다 — 다시 띄우지 않는다", () => {
  const h = fakeHarness("bad-nres", { resumeRc: 1, rc: 1 });
  for (const bad of ["2x", ""]) {
    const argv = stop(h, ["--resume", "c-1"], 2);
    argv[6] = bad;   // ["sh","-c",<스크립트>,"lively-launch",<안내>,<못찾음 안내>,<nres>,…]
    const r = run(argv);
    assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1"], `nres=${JSON.stringify(bad)}`);
    assert.match(r.out, /SHELL_ALIVE/);
    assert.doesNotMatch(r.out, /\[: /, "깨진 값이 사람 화면에 셸 오류를 찍지 않는다");
  }
});
test("L9 이어 열기 인자 수가 실행 인자보다 많으면(있을 수 없는 조합) 다시 띄우지 않는다", () => {
  const h = fakeHarness("short", { resumeRc: 1, rc: 1 });
  const r = run(stop(h, [], 2));
  assert.deepEqual(argsLines(r.out), ["ARGS:"]);
  assert.match(r.out, /SHELL_ALIVE/);
});
test("L10 기준 초(LIVELY_LAUNCH_QUICK_SEC)가 깨졌으면 20초로 본다 — 곧바로 죽은 이어 열기는 여전히 새 대화로", () => {
  const h = fakeHarness("bad-quick", { resumeRc: 1, rc: 0 });
  const r = run(stop(h, ["--resume", "c-1"], 2), { LIVELY_LAUNCH_QUICK_SEC: "abc" });
  assert.deepEqual(argsLines(r.out), ["ARGS:--resume c-1", "ARGS:"]);
});
test("L11 런처 고르기 — 규칙 세션(stopRule) ∧ claude·codex·agy 만 새 런처 · 그 밖은 종전 런처(셸로 떨어짐) · 인자 수는 정수만", () => {
  const isNew = (a: string[]) => a[2].includes("quick_sec");
  for (const k of ["claude", "codex", "antigravity"]) assert.ok(isNew(harnessLaunchArgv(k, ["x"], "linux", { stopRule: true })), k);
  assert.deepEqual([...STOP_RULE_HARNESSES].sort(), ["antigravity", "claude", "codex"]);
  for (const k of ["grok", "opencode"]) assert.ok(!isNew(harnessLaunchArgv(k, ["x"], "linux", { stopRule: true })), k);
  assert.ok(!isNew(harnessLaunchArgv("claude", ["x"], "linux")), "규칙 밖(셀프호스트·위탁)");
  assert.equal(harnessLaunchArgv("claude", ["x", "--resume", "c"], "linux", { stopRule: true, resumeArgc: 2 })[6], "2");
  for (const bad of [-1, 1.5, Number.NaN, undefined]) assert.equal(harnessLaunchArgv("claude", ["x"], "linux", { stopRule: true, resumeArgc: bad })[6], "0", String(bad));
  //  윈도우는 런처를 씌우지 않는다(종전 그대로 — raw argv)
  assert.deepEqual(harnessLaunchArgv("claude", ["claude"], "win32", { stopRule: true, resumeArgc: 0 }), ["claude"]);
});

// ── #4783 하네스가 스스로 끝나면 종료코드를 게이트웨이에 알린다(report) — 사양 엣지 표 D ─────────────────────────────
//  관측은 **가짜 curl** 이 남긴 부작용이다: 불릴 때마다 argv 를 줄마다(args.N) · 표준입력을 그대로(stdin.N) 남기고 FAKE_CURL_RC 로 끝난다.
//  보고 내용(어디로 · 무엇을 · 어떤 머리글로)은 그 두 파일로 단언한다 — 로그 문구가 아니다.
function curlRig(name: string, o: { rc?: number; home?: Record<string, string> } = {}) {
  const root = join(dir, "rig-" + name);
  const bin = join(root, "bin");
  const log = join(root, "log");
  const home = join(root, "home");
  mkdirSync(bin, { recursive: true }); mkdirSync(log, { recursive: true }); mkdirSync(home, { recursive: true });
  const curl = join(bin, "curl");
  writeFileSync(curl, [
    "#!/bin/sh",
    `n=$(ls "${log}" | grep -c '^args\\.' || true); n=$((n+1))`,
    `for a in "$@"; do printf '%s\\n' "$a"; done > "${log}/args.$n"`,
    `cat > "${log}/stdin.$n"`,
    `exit \${FAKE_CURL_RC:-0}`,
  ].join("\n") + "\n");
  chmodSync(curl, 0o755);
  for (const [rel, body] of Object.entries(o.home || {})) {
    const f = join(home, rel);
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, body);
  }
  const env = (extra: Record<string, string> = {}) => ({ PATH: `${bin}:${process.env.PATH || "/usr/bin:/bin"}`, HOME: home, FAKE_CURL_RC: String(o.rc ?? 0), ...extra });
  const calls = () => readdirSync(log).filter((f) => f.startsWith("args.")).sort().map((f) => {
    const n = f.slice(5);
    return { args: readFileSync(join(log, f), "utf8").split("\n").filter(Boolean), stdin: existsSync(join(log, "stdin." + n)) ? readFileSync(join(log, "stdin." + n), "utf8") : "" };
  });
  return { env, calls };
}
const TOKEN = "lvly_hook_TESTTOKEN_abc.DEF-123";
const SID = "box-test-0001";
const bodyOf = (c: { args: string[] }) => JSON.parse(c.args[c.args.indexOf("--data") + 1]);
const urlOf = (c: { args: string[] }) => c.args[c.args.length - 1];

test("R1 rc 0(사람이 끝냄) → 한 번 보고: code 0 · quick 0 · 그 세션의 /ended · 토큰은 argv 에 없고 표준입력에만 · 종료코드 0", () => {
  const rig = curlRig("r1");
  const h = fakeHarness("r1", { resumeRc: 0, rc: 0 });
  const r = run(stop(h, ["--model", "opus"], 0), rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN, LVLY_TENANT_SLUG: "lively-46e3" }));
  assert.equal(r.code, 0);
  const cs = rig.calls();
  assert.equal(cs.length, 1, "[배선] 가짜 curl 이 실제로 한 번 불렸다");
  const c = cs[0];
  assert.equal(urlOf(c), `http://localhost:8080/api/ui/terminal/sessions/${SID}/ended`, "gateway-url 파일·env 가 없으면 기본 주소");
  const b = bodyOf(c);
  assert.equal(b.code, 0); assert.equal(b.quick, 0);
  assert.ok(Number.isInteger(b.t0) && b.t0 > 1_600_000_000, "t0 = 하네스를 띄운 시각(epoch초)");
  assert.ok(!c.args.some((a) => a.includes(TOKEN)), "🔴 토큰이 argv 에 실리면 ps 로 보인다");
  assert.match(c.stdin, new RegExp(`authorization: Bearer ${TOKEN.replace(/[.]/g, "\\.")}`));
  assert.match(c.stdin, new RegExp(`x-lively-session: ${SID}`));
  assert.match(c.stdin, /x-lively-workspace: lively-46e3/);
  assert.ok(c.args.includes("-K") && c.args[c.args.indexOf("-K") + 1] === "-", "curl 설정은 표준입력(-K -)");
});

test("R2 ① 한동안 돌다 rc 3 → 보고 code 3 · quick 0 · 셸 없이 그 코드로 끝", () => {
  const rig = curlRig("r2");
  const h = fakeHarness("r2", { resumeRc: 0, rc: 3, sleep: 1 });
  const r = run(stop(h, [], 0), rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN, LIVELY_LAUNCH_QUICK_SEC: "0" }));
  assert.equal(r.code, 3);
  assert.doesNotMatch(r.out, /SHELL_ALIVE/);
  const cs = rig.calls();
  assert.equal(cs.length, 1);
  assert.deepEqual([bodyOf(cs[0]).code, bodyOf(cs[0]).quick], [3, 0]);
  assert.ok(!cs[0].stdin.includes("x-lively-workspace"), "워크스페이스 env 가 없으면 그 머리글을 안 싣는다");
});

test("R3 ③ 뜨자마자 rc 2 → 보고 code 2 · quick 1(기동 실패) · 안내 + 셸은 그대로", () => {
  const rig = curlRig("r3");
  const h = fakeHarness("r3", { resumeRc: 0, rc: 2 });
  const r = run(stop(h, [], 0), rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN }));
  assert.match(r.out, /SHELL_ALIVE/);
  assert.match(r.out, /예기치 않게 종료/);
  const cs = rig.calls();
  assert.equal(cs.length, 1);
  assert.deepEqual([bodyOf(cs[0]).code, bodyOf(cs[0]).quick], [2, 1]);
});

test("R4 rc 129(tmux 가 판을 닫음) → 보고하지 않는다", () => {
  const rig = curlRig("r4");
  const h = fakeHarness("r4", { resumeRc: 0, rc: 129, sleep: 1 });
  const r = run(stop(h, [], 0), rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN, LIVELY_LAUNCH_QUICK_SEC: "0" }));
  assert.equal(r.code, 129);
  assert.equal(rig.calls().length, 0);
});

test("R5 세션 id 가 없거나 이상하면 · 토큰이 없거나 위험한 글자면 → 보고하지 않는다(하네스 종료코드는 그대로)", () => {
  const cases: Array<[string, Record<string, string>]> = [
    ["세션 id 없음", { LIVELY_TOKEN: TOKEN }],
    ["box- 가 아닌 id", { LIVELY_SESSION_ID: "other-1", LIVELY_TOKEN: TOKEN }],
    ["id 에 위험한 글자", { LIVELY_SESSION_ID: "box-a;rm", LIVELY_TOKEN: TOKEN }],
    ["토큰 없음", { LIVELY_SESSION_ID: SID }],
    ["토큰에 따옴표(설정 문법을 깰 수 있다)", { LIVELY_SESSION_ID: SID, LIVELY_TOKEN: 'abc"def' }],
  ];
  for (const [n, e] of cases) {
    const rig = curlRig("r5-" + n.replace(/[^a-z0-9]/gi, "").slice(0, 8) + Math.random().toString(36).slice(2, 6));
    const h = fakeHarness("r5", { resumeRc: 0, rc: 0 });
    const r = run(stop(h, [], 0), rig.env(e));
    assert.equal(r.code, 0, n);
    assert.equal(rig.calls().length, 0, n);
  }
});

test("R6 세션 토큰 파일이 있으면 그 hook 토큰을 쓴다 · gateway-url 파일의 주소로 보낸다", () => {
  const FILE_TOKEN = "lvly_hook_FROMFILE_9";
  const rig = curlRig("r6", { home: {
    [`.lively/session-tokens/${SID}.json`]: JSON.stringify({ hook: FILE_TOKEN, mcp: "x" }),
    ".lively/gateway-url": "https://gw.example.test/\n",
  } });
  const h = fakeHarness("r6", { resumeRc: 0, rc: 0 });
  run(stop(h, [], 0), rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN }));
  const cs = rig.calls();
  assert.equal(cs.length, 1);
  assert.match(cs[0].stdin, new RegExp(`Bearer ${FILE_TOKEN}`));
  assert.ok(!cs[0].stdin.includes(TOKEN), "env 토큰보다 파일이 먼저");
  assert.equal(urlOf(cs[0]), `https://gw.example.test/api/ui/terminal/sessions/${SID}/ended`);
});

test("R6b 뒤늦게 다른 자격 파일이 보이더라도 시작할 때의 종료 보고 번호를 표준 입력으로만 보낸다", () => {
  const reportId = "abc12345".repeat(4);
  const rig = curlRig("r6b", { home: { [`.lively/session-tokens/${SID}.json`]: JSON.stringify({ hook: "late-file-test" }) } });
  run(stop(fakeHarness("r6b", { resumeRc: 0, rc: 0 }), [], 0),
    rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN, LIVELY_SESSION_REPORT_ID: reportId }));
  const [call] = rig.calls();
  assert.ok(call.stdin.includes("x-lively-session-report: " + reportId));
  assert.ok(call.stdin.includes("authorization: Bearer late-file-test"));
  assert.ok(!call.args.some(a=>a.includes(reportId) || a.includes("late-file-test")));
});

test("R7 보내기가 실패하면 두 번까지만 시도하고 · 하네스 종료코드는 그대로 돌려준다", () => {
  const rig = curlRig("r7", { rc: 22 });
  const h = fakeHarness("r7", { resumeRc: 0, rc: 0 });
  const r = run(stop(h, [], 0), rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN }));
  assert.equal(r.code, 0);
  assert.equal(rig.calls().length, 2);
});

test("R8 curl 이 없으면 보고 없이 끝난다(종료코드 그대로)", () => {
  const h = fakeHarness("r8", { resumeRc: 0, rc: 5, sleep: 1 });
  const home = join(dir, "r8home"); mkdirSync(home, { recursive: true });
  //  PATH 에 curl 이 없는 자리만 — date·sleep·sh 는 있어야 ①(돌다 죽음)까지 간다.
  const pathNoCurl = join(dir, "r8path"); mkdirSync(pathNoCurl, { recursive: true });
  for (const b of ["date", "sleep", "sh", "cat", "sed", "head"]) {
    for (const d of ["/bin", "/usr/bin"]) { const src = join(d, b); if (existsSync(src)) { try { writeFileSync(join(pathNoCurl, b), `#!/bin/sh\nexec ${src} "$@"\n`); chmodSync(join(pathNoCurl, b), 0o755); } catch { /* 이미 있음 */ } break; } }
  }
  const r = run(stop(h, [], 0), { PATH: pathNoCurl, HOME: home, LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN, LIVELY_LAUNCH_QUICK_SEC: "0" });
  assert.equal(r.code, 5);
});

test("R9 ② 이어 열기가 곧바로 죽고 새 대화가 정상 종료하면 → 보고는 한 번(code 0) — 첫 실패는 보고하지 않는다", () => {
  const rig = curlRig("r9");
  const h = fakeHarness("r9", { resumeRc: 1, rc: 0 });
  const r = run(stop(h, ["--resume", "c-1"], 2), rig.env({ LIVELY_SESSION_ID: SID, LIVELY_TOKEN: TOKEN }));
  assert.equal(r.code, 0);
  const cs = rig.calls();
  assert.equal(cs.length, 1);
  assert.equal(bodyOf(cs[0]).code, 0);
});
