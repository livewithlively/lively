// 위탁의 판(#6830 work-pane) — 진짜 판 프로그램과 진짜 본체(dist/work-runner.js)를 진짜 프로세스로 돌리고, 가짜 게이트웨이 · tmux · git · 하네스로 부작용을 본다.
//  엣지 표: N1 보통 위탁(곧바로 답 · 자리를 알림 · 비밀은 파일로만 · 성공하면 닫힘) | N2 실패하면 셸로 남고 그 환경에 비밀이 없다 | N3 저장소의 자격이 없다(4xx · 까닭에 자격 글자 없음) · 잠깐의 실패(5xx)
//   N4 준비 중에 멈춤 | N5 같은 세션 번호로 두 번 | N6 같은 위탁의 앞 준비 · 앞 판 | N7 꼴이 틀린 부탁 | N8 떠 있는 판 멈추기 · 없는 판 · 모르는 오류 | N9 앞 시도가 남긴 파일 | N10 알림이 5xx 를 받음
//   N11 준비가 끝나기를 기다리기(끝남 · 상한) | N12 tmux 가 판을 못 띄움(그 파일은 판의 계정만 읽고 · 그 글이 오류에 섞여도 가린다) | N13 codex(고른 실행 파일 · 지시는 stdin)
//   N14 판이 뜬 직후 tmux 서버가 죽음
//  ⚠ TMUX_BIN · 공유 루트는 모듈을 부를 때 읽힌다 → env 를 먼저 심고 동적 import 한다. 가짜 명령이 sh 스크립트라 윈도우에서는 건너뛴다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "win32") { console.log("↷ work-pane — win32 건너뜀(가짜 명령이 sh 스크립트)"); process.exit(0); }

const RUNNER = fileURLToPath(new URL("../work-runner.js", import.meta.url));
if (!fs.existsSync(RUNNER)) execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/build-work-runner.mjs", import.meta.url))], { stdio: "inherit" });
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lvly-work-pane-"))), at = (...p: string[]): string => path.join(tmp, ...p);
for (const d of ["bin", "home", "it's shared", "panes"]) fs.mkdirSync(at(d));
const SHARED = at("it's shared"), REAL_GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const script = (name: string, body: string): void => fs.writeFileSync(at("bin", name), body, { mode: 0o755 });
//  진짜 tmux 가 하는 일 — 판을 새 세션(프로세스 묶음)으로 띄우고, 닫으면 그 묶음에 SIGHUP 을 보낸다.
fs.writeFileSync(at("pane.cjs"), `
const fs = require("fs"), cp = require("child_process"), [, , op, ...a] = process.argv, of = (k) => a[a.indexOf(k) + 1], file = (id) => ${JSON.stringify(at("panes"))} + "/" + id;
if (op === "new-session") {
  if (fs.existsSync(${JSON.stringify(at("tmux-gone"))})) process.exit(0);
  if (fs.existsSync(${JSON.stringify(at("tmux-broken"))})) {
    const dir = of("-c") + "/.lively-task", kept = fs.readdirSync(dir).flatMap((t) => fs.readdirSync(dir + "/" + t).filter((f) => f.startsWith(".lease-")).map((f) => dir + "/" + t + "/" + f));
    fs.writeFileSync(${JSON.stringify(at("secrets"))}, JSON.stringify(kept.map((f) => [f.replace(/^.*[.]lease-[0-9a-f]+-/, ""), (fs.statSync(f).mode & 0o777).toString(8)]).sort()));
    console.error("fork failed: no space\\n" + kept.filter((f) => f.endsWith(".json")).map((f) => fs.readFileSync(f, "utf8")).join("")); process.exit(1);
  }
  if (fs.existsSync(file(of("-s")))) { console.error("duplicate session: " + of("-s")); process.exit(1); }
  const env = { ...process.env }; let i = 0;
  for (; i < a.length && a[i].startsWith("-"); i++) { if (a[i] === "-e") { const kv = a[++i]; env[kv.slice(0, kv.indexOf("="))] = kv.slice(kv.indexOf("=") + 1); } else if (a[i] !== "-d") i++; }
  const p = cp.spawn(a[i], a.slice(i + 1), { cwd: of("-c"), env, detached: true, stdio: ["ignore", "ignore", fs.openSync(${JSON.stringify(at("panes.err"))}, "a")] }); p.unref();
  fs.writeFileSync(file(of("-s")), String(p.pid)); process.exit(0);
}
if (fs.existsSync(${JSON.stringify(at("tmux-lost"))})) { console.error("lost server"); process.exit(1); }
if (!fs.existsSync(file(of("-t")))) { console.error("can't find session: " + of("-t")); process.exit(1); }
try { process.kill(-Number(fs.readFileSync(file(of("-t")), "utf8")), "SIGHUP"); } catch {}
fs.rmSync(file(of("-t")));
`);
script("tmux", `#!/bin/sh\nprintf '%s\\n' "$*" >> "${at("tmux.log")}"\ncase "$1" in new-session|kill-session) exec "${process.execPath}" "${at("pane.cjs")}" "$@";; esac\nif [ -e "${at("tmux-gone")}" ]; then echo "no server running on /tmp/tmux-1/default" >&2; exit 1; fi\n`);
//  원격에 닿는 것은 clone 하나다. git-mode 가 어떻게 답할지 정한다.
fs.mkdirSync(at("origin")); for (const a of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "처음"]]) execFileSync(REAL_GIT, a, { cwd: at("origin") });
script("git", `#!/bin/sh\nif [ "$1" = clone ]; then\n  echo clone >> "${at("git.log")}"\n  case "$(cat "${at("git-mode")}")" in\n    denied) echo "fatal: Authentication failed for 'https://bot:GIT-SECRET-VALUE@git.example.com/a/app.git/' GIT-SECRET-VALUE" >&2; exit 128;;\n    down) echo "fatal: unable to access: Could not resolve host: git.example.com" >&2; exit 128;;\n    slow) while [ ! -e "${at("git-go")}" ]; do sleep 0.1; done;;\n  esac\n  for a; do last="$a"; done\n  exec "${REAL_GIT}" clone -q "${at("origin")}" "$last"\nfi\nexec "${REAL_GIT}" "$@"\n`);
const HARNESS = `#!/bin/sh\nexec "${process.execPath}" "${at("harness.cjs")}" "$0" "$@"\n`; script("claude", HARNESS); script("codex", HARNESS);
fs.writeFileSync(at("harness.cjs"), `
const fs = require("fs"); let said = ""; process.stdin.on("data", (d) => { said += d; }).on("end", () => {
  fs.appendFileSync(${JSON.stringify(at("harness.log"))}, JSON.stringify({ bin: process.argv[2], argv: process.argv.slice(3), cwd: process.cwd(), said, pid: process.pid, session: process.env.LIVELY_SESSION_ID, gateway: process.env.LIVELY_GATEWAY_URL,
    leak: /BOOT-SECRET|CALLBACK-SECRET/.test(JSON.stringify(process.env)) }) + "\\n");
  if (said.includes("오래")) return setInterval(() => {}, 1000);
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "했습니다" })); process.exit(said.includes("실패") ? 3 : 0);
});`);
//  실패한 판이 남기는 셸 — 환경을 적고 기다린다.
script("keep", `#!/bin/sh\nenv > "${at("kept")}"\nexec sleep 60\n`);
fs.writeFileSync(at("home", ".profile"), `PATH="${at("bin")}:$PATH"\n`);
Object.assign(process.env, { TMUX_BIN: at("bin", "tmux"), TERMINAL_ROOT_SHARED: SHARED, HOME: at("home"), PATH: `${at("bin")}:${process.env.PATH}`, SHELL: at("bin", "keep"), LIVELY_MULTIPROFILE: "0" });
for (const k of ["ITEMS_DATABASE_URL", "LIVELY_GATEWAY_URL", "LIVELY_SESSION_ID", "CODEX_HOME"]) delete process.env[k];
const { startWork, stopWork, worksSettled } = await import("./work-pane.js");
type Input = import("./work-pane.js").WorkPaneInput;

const read = (f: string): string => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
const lines = (f: string): string[] => read(f).split("\n").filter(Boolean);
const runs = (): Array<Record<string, any>> => lines(at("harness.log")).map((l) => JSON.parse(l) as Record<string, any>);
const until = async (what: string, f: () => boolean, ms = 30_000): Promise<void> => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return; await new Promise((r) => setTimeout(r, 40)); } assert.fail(`${what} — ${ms}ms 안에 일어나지 않았다\n${read(at("panes.err")).slice(-800)}`); };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** 가짜 게이트웨이 하나와, 그 게이트웨이의 위탁 하나. */
let no = 0;
async function world(prompt = "지시", o: { harness?: string; failing?: number } = {}) {
  const n = ++no, seen: Array<{ kind: string; auth: string; ws: string; body: any }> = []; let failing = o.failing ?? 0;
  const srv = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }); q.on("end", () => {
    const kind = String(q.url).split("/").pop()!; assert.equal(q.url, `/api/agent-jobs/${n}/${kind}`);
    if (kind === "boot-failed" && failing-- > 0) { r.writeHead(503); return r.end(); }
    seen.push({ kind, auth: String(q.headers.authorization), ws: String(q.headers["x-lively-workspace"]), body: JSON.parse(b) }); r.writeHead(200, { "content-type": "application/json" });
    r.end(JSON.stringify(kind === "boot" ? { id: n, secret: "CALLBACK-SECRET", code: fs.readFileSync(RUNNER, "utf8"), tickMs: 200, work: { harness: o.harness ?? "claude", flags: [], prompt, timeoutMs: 60_000, stallMs: 0, env: {} } } : { cancel: false }));
  }); });
  await new Promise<void>((ok) => { srv.listen(0, "127.0.0.1", ok); });
  const report = `http://127.0.0.1:${(srv.address() as { port: number }).port}`, sessionId = `box-kim-${String(n).padStart(8, "0")}`;
  const input = (x: Partial<Input> = {}): Input => ({ user: { userId: "kim" } as Input["user"], taskId: 100 + n, jobId: n, sessionId, boot: `BOOT-SECRET-${n}`, subpath: "", harness: o.harness ?? "claude", report, gatewayUrl: "https://hooks.example.com", tenantSlug: "acme", ...x });
  const of = (kind: string) => seen.filter((s) => s.kind === kind), pane = (id = sessionId): boolean => fs.existsSync(at("panes", id));
  return { n, seen, of, input, sessionId, pane, pid: (id = sessionId) => Number(read(at("panes", id))), taskDir: path.join(SHARED, "delegated", `task-${100 + n}`, ".lively-task", String(100 + n)), close: () => { srv.closeAllConnections(); srv.close(); } };
}
const repo = (mode: string): Partial<Input> => { fs.writeFileSync(at("git-mode"), mode); fs.rmSync(at("git-go"), { force: true }); return { repo: `app-${++no}`, repoAuth: { gitUrl: "https://git.example.com/a/app.git", defaultBranch: null, secret: { https_token: "GIT-SECRET-VALUE" } } as unknown as Input["repoAuth"] }; };
let pass = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };

try {
  await t("N1 곧바로 답하고 뒤에서 띄운다 · 자리를 첫 말에 알린다 · 비밀은 명령줄에도 남은 파일에도 없다 · 성공하면 판이 닫힌다", async () => {
    const w = await world(); assert.deepEqual(startWork(w.input()), { sessionId: w.sessionId }); assert.equal(w.pane(), false, "답하기 전에 띄웠다");
    await until("결과", () => w.of("result").length === 1); const [boot] = w.of("boot"), ws = path.join(SHARED, "delegated", `task-${100 + w.n}`), run = runs().at(-1)!;
    assert.deepEqual([boot!.auth, boot!.ws, boot!.body], [`Bearer BOOT-SECRET-${w.n}`, "acme", { task_dir: w.taskDir, workspace: ws }]);
    assert.deepEqual([w.of("result")[0]!.auth, w.of("result")[0]!.ws, w.of("result")[0]!.body.work.summary], ["Bearer CALLBACK-SECRET", "acme", "했습니다"]);
    assert.deepEqual([run.cwd, run.said, run.session, run.gateway, run.leak], [ws, "지시", w.sessionId, "https://hooks.example.com", false]);
    assert.deepEqual([read(path.join(w.taskDir, "exit")).trim(), read(path.join(w.taskDir, "prompt.txt"))], ["0", "지시"]); assert.match(read(path.join(w.taskDir, "stream.jsonl")), /했습니다/);
    await until("판이 닫힘", () => !alive(w.pid())); assert.equal(fs.existsSync(at("kept")), false, "성공한 판이 셸로 남았다");
    assert.deepEqual(fs.readdirSync(w.taskDir).filter((f) => f.startsWith(".lease-")), []); const log = read(at("tmux.log"));
    assert.ok(!log.includes("BOOT-SECRET")); for (const [k, v] of [["@box_owner", "kim"], ["@box_task", String(100 + w.n)], ["@box_kind", "task"], ["@box_dir", ws]]) assert.ok(log.includes(`set-option -t ${w.sessionId} ${k} ${v}`), k);
    assert.ok(files(SHARED).every((f) => !read(f).includes("BOOT-SECRET"))); w.close();
  });
  await t("N2 실패한 판은 셸로 남고, 그 셸의 환경에 비밀이 없다", async () => {
    const w = await world("실패할 일"); startWork(w.input()); await until("셸", () => read(at("kept")).includes("LIVELY_TASK_WS")); assert.equal(w.of("result")[0]!.body.work.exit, 3);
    assert.ok(alive(w.pid())); assert.doesNotMatch(read(at("kept")), /SECRET|LVLY_JOB_|LVLY_WORK_AT/); await stopWork(w.sessionId); await until("셸이 닫힘", () => !alive(w.pid() || 2 ** 30)); w.close();
  });
  await t("N3 저장소를 준비하지 못하면 띄우지 않고 까닭과 상태 코드를 알린다 · 까닭에 자격 글자가 없다", async () => {
    for (const [mode, status, why] of [["denied", 401, /git 계정이 등록되지 않았거나/], ["down", 502, /resolve host/]] as const) {
      const w = await world(), before = runs().length; startWork(w.input(repo(mode))); await until("알림", () => w.of("boot-failed").length === 1); const { auth, ws, body } = w.of("boot-failed")[0]!;
      assert.deepEqual([auth, ws, body.stage, body.status], [`Bearer BOOT-SECRET-${w.n}`, "acme", "prepare", status]); assert.match(body.message, why); assert.doesNotMatch(body.message, /SECRET/);
      await worksSettled(5000); assert.equal(w.pane(), false); assert.equal(runs().length, before); w.close();
    }
  });
  await t("N4 준비하는 중에 멈추면 띄우지 않고 알리지도 않는다", async () => {
    const w = await world(); startWork(w.input(repo("slow"))); const n = lines(at("git.log")).length; await until("받기 시작", () => lines(at("git.log")).length > n);
    assert.deepEqual(await stopWork(w.sessionId), { ok: true }); fs.writeFileSync(at("git-go"), ""); await worksSettled(20_000); assert.deepEqual([w.pane(), w.seen.length], [false, 0]); w.close();
  });
  await t("N5 같은 세션 번호로 두 번 부탁받아도 판은 하나다(준비 중 · 띄운 뒤)", async () => {
    const w = await world("오래 걸리는 일"), log = (): number => lines(at("tmux.log")).filter((l) => l.startsWith("new-session") && l.includes(w.sessionId)).length;
    startWork(w.input()); assert.deepEqual(startWork(w.input()), { sessionId: w.sessionId }); await until("하네스", () => runs().at(-1)?.session === w.sessionId); startWork(w.input()); await worksSettled(20_000);
    assert.deepEqual([log(), w.of("boot-failed").length], [1, 0]); assert.ok(alive(w.pid())); await stopWork(w.sessionId); w.close();
  });
  await t("N6 같은 위탁을 다시 맡으면 앞 준비가 끝나기를 기다렸다가 새것만 띄운다 · 앞 판이 떠 있으면 걷는다", async () => {
    const w = await world("오래 걸리는 일"), ids = ["a", "b", "c"].map((c) => `box-kim-${c.repeat(8)}`) as [string, string, string], slow = repo("slow"), n = lines(at("git.log")).length;
    startWork(w.input({ ...slow, sessionId: ids[0] })); await until("받기 시작", () => lines(at("git.log")).length > n); startWork(w.input({ ...slow, sessionId: ids[1] }));
    await new Promise((r) => setTimeout(r, 300)); assert.equal(lines(at("git.log")).length, n + 1, "앞 준비가 끝나기 전에 시작했다"); fs.writeFileSync(at("git-go"), "");
    await until("새 판", () => runs().at(-1)?.session === ids[1]); assert.equal(w.pane(ids[0]), false); const old = w.pid(ids[1]), harness = runs().at(-1)!; assert.match(harness.cwd, /\/app-\d+$/);
    startWork(w.input({ ...slow, sessionId: ids[2] })); await until("셋째 판", () => runs().at(-1)?.session === ids[2]); assert.equal(w.pane(ids[1]), false); assert.ok(!alive(old) && !alive(harness.pid), "앞 판이 남았다"); await stopWork(ids[2]); w.close();
  });
  await t("N7 꼴이 틀린 부탁은 던지고 아무것도 만들지 않는다", async () => {
    const w = await world(), dirs = (): string[] => fs.readdirSync(path.join(SHARED, "delegated")), before = dirs();
    for (const x of [{ sessionId: "job-7-0a1b2c3d" }, { sessionId: "box-kim-0a1b2c3d;x" }, { jobId: 0 }, { jobId: 1.5 }, { taskId: 0 }, { taskId: "7" as unknown as number }, { boot: "" }, { report: "https://x; rm -rf /" }, { report: "" }, { harness: "shell" }, { harness: "없는것" }] as Array<Partial<Input>>) assert.throws(() => startWork(w.input(x)), JSON.stringify(x));
    await worksSettled(1000); assert.deepEqual([dirs(), w.pane(), w.seen.length], [before, false, 0]); w.close();
  });
  await t("N8 멈추면 하네스까지 끝난다 · 없는 판이면 조용하고, 닫지 못했으면 던진다 · 다른 꼴의 세션은 건드리지 않는다", async () => {
    const w = await world("오래 걸리는 일"); startWork(w.input()); await until("하네스", () => runs().at(-1)?.session === w.sessionId); const { pid } = runs().at(-1)!, pane = w.pid();
    await stopWork(w.sessionId); await until("끝남", () => !alive(pid) && !alive(pane)); await until("마지막 보고", () => w.of("result").length === 1); assert.equal(w.of("result")[0]!.body.work.stop, "closed"); assert.deepEqual(await stopWork(w.sessionId), { ok: true });
    fs.writeFileSync(at("tmux-lost"), ""); await assert.rejects(stopWork(w.sessionId), /lost server/); fs.rmSync(at("tmux-lost")); const n = lines(at("tmux.log")).length;
    await assert.rejects(stopWork("job-7-0a1b2c3d"), /꼴/); assert.equal(lines(at("tmux.log")).length, n); w.close();
  });
  await t("N9 앞 시도가 남긴 끝 표시와 지시는 지운다 — 지시를 남이 읽기 전용으로 적어 두었어도", async () => {
    const w = await world("새 지시"); fs.mkdirSync(w.taskDir, { recursive: true }); for (const [f, v] of [["exit", "9"], ["stream.jsonl", "옛 줄\n"], ["prompt.txt", "옛 지시"]] as const) fs.writeFileSync(path.join(w.taskDir, f), v, { mode: 0o444 });
    startWork(w.input()); await until("첫 말", () => w.of("boot").length === 1 || w.of("result").length === 1); await until("결과", () => w.of("result").length === 1);
    assert.deepEqual([runs().at(-1)!.said, read(path.join(w.taskDir, "exit")).trim()], ["새 지시", "0"]); assert.doesNotMatch(read(path.join(w.taskDir, "stream.jsonl")), /옛 줄/); w.close();
  });
  await t("N10 준비 실패를 알리다 5xx 를 받으면 다시 알린다", async () => {
    const w = await world("지시", { failing: 1 }); startWork(w.input(repo("denied"))); await until("알림", () => w.of("boot-failed").length === 1); w.close();
  });
  await t("N11 준비하던 것이 끝나기를 기다린다 · 상한을 넘으면 그냥 돌아온다", async () => {
    const w = await world(), t0 = Date.now(); startWork(w.input(repo("slow"))); await worksSettled(700); const took = Date.now() - t0; assert.ok(took >= 700 && took < 5000, `${took}ms`); assert.equal(w.pane(), false);
    fs.writeFileSync(at("git-go"), ""); await worksSettled(30_000); assert.equal(w.pane(), true, "준비가 끝나기 전에 돌아왔다"); await until("결과", () => w.of("result").length === 1); w.close();
  });
  await t("N12 ★ tmux 가 판을 못 띄우면 비밀 파일을 지우고 알린다 · 그 파일은 그 계정만 읽고, 그 글이 tmux 의 말에 섞여도 까닭에는 비밀이 없다", async () => {
    const w = await world(); fs.writeFileSync(at("tmux-broken"), ""); startWork(w.input()); await until("알림", () => w.of("boot-failed").length === 1); fs.rmSync(at("tmux-broken"));
    const { body } = w.of("boot-failed")[0]!; assert.deepEqual([body.stage, body.status], ["prepare", 0]); assert.match(body.message, /no space\n\{"jobId":/); assert.doesNotMatch(body.message, /BOOT-SECRET/); assert.deepEqual(fs.readdirSync(w.taskDir).filter((f) => f.startsWith(".lease-")), []);
    assert.deepEqual(JSON.parse(read(at("secrets"))), [["pane.cjs", "600"], ["pane.json", "600"]]); w.close();
  });
  await t("N13 codex 는 고른 실행 파일로, 지시는 stdin 으로", async () => {
    const w = await world("코덱스 일", { harness: "codex" }); startWork(w.input()); await until("결과", () => w.of("result").length === 1); const run = runs().at(-1)!;
    assert.deepEqual([path.basename(run.bin), run.said, run.argv[0]], ["codex", "코덱스 일", "exec"]); assert.ok(lines(at("tmux.log")).some((l) => l === `set-option -t ${w.sessionId} @box_harness codex`)); w.close();
  });
  await t("N14 ★ 판이 뜨자마자 tmux 서버가 죽어도 비밀 파일을 지우고 알린다 — 읽고 지울 판이 없다", async () => {
    const w = await world(), asked = runs().length; fs.writeFileSync(at("tmux-gone"), ""); startWork(w.input()); await until("알림", () => w.of("boot-failed").length === 1); fs.rmSync(at("tmux-gone"));
    assert.match(w.of("boot-failed")[0]!.body.message, /no server running/); assert.deepEqual(fs.readdirSync(w.taskDir).filter((f) => f.startsWith(".lease-")), []); assert.equal(runs().length, asked); w.close();
  });
} finally {
  for (const f of fs.readdirSync(at("panes"))) { try { process.kill(-Number(read(at("panes", f))), "SIGKILL"); } catch { /* 이미 끝났다 */ } }
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`# ${pass} pass`);
