// 위탁과 정기 작업의 판 본체(#6830) — 받은 하네스를 한 번 돌리고, 결과를 게이트웨이에 알린 뒤 빠진다.
//  에이전트 실행의 본체(runner.ts RUNNER_SOURCE)와 다른 점: 시킨 사람이 제 컴퓨터에서 하네스를 부른 것과 같게 돈다. 그 사람의 설정 · 훅 · MCP 를 그대로 쓰고, 작업용 토큰이나 시스템 지시를 싣지 않는다.
//   진행은 작업 폴더의 파일로 남긴다(위탁 로그가 그것을 읽는다 — node/tasks.tailTask). 하네스를 띄우는 명령과 결과를 읽는 법은 headless.ts 의 표 하나를 쓴다.
//  파일 하나로 묶여(scripts/build-work-runner.mjs) 부트 응답의 code 로 간다. 컴퓨터의 라이블리가 옛 판이어도 본체는 게이트웨이와 같은 판이다. 저장소 · 로그 · 터미널 모듈을 들이지 않는다.
import cp from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { ARGV_PROMPT_MAX, HEADLESS, SUMMARY_CAP, extractFailure, extractResult, readTrace } from "../node/headless.js";
import { MODEL_LIST, listModels, newestModel } from "../node/model-line.js";
import { tryRunMetrics, type RunMetrics } from "../node/run-metrics.js";
import { CARRY_ON, RENEW_BEFORE_MS, REVIVE_MS, WORK_AT_ENV } from "./pane-terms.js";

/** 부트 응답 — 판이 받는 것(게이트웨이가 만든다). */
export interface WorkJob {
  id: number;
  /** 콜백 비밀(Bearer) — 판의 메모리에만 있다. */
  secret: string;
  /** 이 본체의 글(dist/work-runner.js). */
  code: string;
  tickMs: number;
  work: WorkSpec;
}
export interface WorkSpec {
  /** headless.ts 표의 이름. */
  harness: string;
  /** 하네스에 덧붙일 인자(모델 · 깊이 · 규칙). 셸을 거치지 않으므로 따옴표로 감싸지 않은 값 그대로다. */
  flags: string[];
  prompt: string;
  timeoutMs: number;
  /** 하네스가 이만큼 한 바이트도 내지 않으면 끊는다. 0 이면 보지 않는다. */
  stallMs: number;
  /** 하네스에만 주는 환경. */
  env: Record<string, string>;
  /** 빌린 Claude 토큰. until = 끝나는 때(ms), 오래가는 토큰이면 null. */
  claude?: { token: string; until: number | null };
  /** 빌린 Codex 로그인(auth.json 한 벌)과, 그 판만의 폴더를 열고 닫는 셸 글(node/codex-run-home). 받는 이름은 LV_LOGIN · LV_CH · LV_SRC 다. */
  codex?: { login: string; open: string; close: string };
}
/** 이 컴퓨터가 정한 자리 — 게이트웨이는 경로를 모른다. 판이 환경 하나(JSON)로 넘기고 본체가 읽자마자 지운다. */
export interface WorkAt {
  /** 스트림과 종료 코드를 남기는 폴더. */
  taskDir: string;
  /** 하네스가 도는 폴더. */
  workspace: string;
  /** 하네스의 실행 파일(윈도우는 앞에 붙는 것까지). */
  bin: string[];
  /** 게이트웨이로 잇는 루프백 포트. 판이 떠야 정해져 글자로 온다(node/job-pane PANE_PORT). */
  port: number | string;
  tenant: string | null;
}

/** 하네스가 스스로 끝나지 않은 까닭. closed = 판이 밖에서 닫혔다(사람이 세션을 닫았거나 컴퓨터가 꺼진다). */
export type WorkStop = "timeout" | "stall" | "canceled" | "closed";
export interface WorkReport {
  /** 하네스의 종료 코드. 신호로 끝났으면 셸처럼 128 을 더한 수, 띄우지 못했으면 127. null = 모른다(중앙 샌드박스에서 신호로 끝났거나 기록 없이 사라진 판). */
  exit: number | null;
  stop: WorkStop | null;
  /** 마지막 답(8KB). 하네스가 한 줄도 내지 않았으면 빈 글이다 — 일을 했는지 가르는 근거라 지어내지 않는다(ai-accounts/delegate.workedIn). */
  summary: string;
  /** 하네스가 스트림에 적은 실패의 까닭. 따로 적지 않는 하네스면 빈 글. */
  failure: string;
  /** 하네스가 판을 실패로 끝내며 한 말과 대화의 번호 — 도중에 끊긴 일을 다음 계정으로 이을 때 쓴다. */
  said: string;
  conversation: string | null;
  /** 표준 오류의 끝. */
  error: string;
  metrics: RunMetrics | null;
  /** 이 컴퓨터의 시간대 — Codex 는 한도가 풀리는 때를 시간대 없이 적는다. */
  tz: string | null;
}

/** 하네스가 토큰을 읽는 파일 번호. 환경에 실으면 하네스가 띄운 셸이 프로세스 목록에서 읽을 수 있다(runner.ts). */
const TOKEN_FD = 4;
const WIN = process.platform === "win32";
/** 끝난 스트림을 이보다 많이 읽지 않는다 — 글 하나로 담을 수 있는 크기에 끝이 있다. */
const STREAM_MAX = 256 * 1024 * 1024;
const nap = (ms: number): Promise<void> => new Promise((ok) => { setTimeout(ok, ms); });
const sizeOf = (p: string): number => { try { return fs.statSync(p).size; } catch { return 0; } };
/** 파일의 끝에서 max 바이트. 없으면 빈 글. */
function tailOf(p: string, max: number): string {
  try {
    const fd = fs.openSync(p, "r");
    try {
      const size = fs.fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, max));
      for (let at = 0; at < buf.length;) { const n = fs.readSync(fd, buf, at, buf.length - at, size - buf.length + at); if (!n) break; at += n; }
      return buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return ""; }
}

/** 하네스의 셸이 띄운 것은 저마다 새 묶음이라 묶음 끊기가 닿지 않는다. 물려받은 표식으로 찾아 끊는다(맥은 그 묶음까지). */
function killMarked(mark: string): void {
  const hit = (pid: number): void => { try { process.kill(pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } };
  try {
    if (process.platform === "linux") {
      for (const p of fs.readdirSync("/proc")) {
        if (!/^[0-9]+$/.test(p) || Number(p) === process.pid) continue;
        let env = ""; try { env = fs.readFileSync(`/proc/${p}/environ`, "latin1"); } catch { /* 남의 것이거나 끝났다 */ }
        if (env.includes(mark)) hit(Number(p));
      }
    } else if (!WIN) {
      const rows = cp.execFileSync("/bin/ps", ["eww", "-axo", "pgid=,command="], { encoding: "utf8", maxBuffer: 1 << 27, timeout: 10_000 }).split("\n");
      for (const g of new Set(rows.filter((l) => l.includes(mark)).map((l) => Number(l.trim().split(" ")[0])))) if (g > 1) hit(-g);
    }
  } catch { /* 목록을 읽지 못했다 — 남은 것은 컴퓨터가 거둔다 */ }
}

/** 이 컴퓨터의 Codex 설정에 적힌 모델. 다른 회사의 서버(model_provider)나 묶음 설정(profile)을 쓰면 무엇으로 도는지 여기서 알 수 없다 — 빈 글이다. */
function configuredModel(env: NodeJS.ProcessEnv): string {
  let text = ""; try { text = fs.readFileSync(path.join(env.CODEX_HOME || path.join(env.HOME || os.homedir(), ".codex"), "config.toml"), "utf8").split(/^\s*\[/m)[0]!; } catch { /* 설정이 없다 */ }
  const of = (k: string): string => new RegExp(`^\\s*${k}\\s*=\\s*["']([^"'\\n]+)["']`, "m").exec(text)?.[1] ?? "";
  return !of("profile") && /^(?:openai)?$/.test(of("model_provider")) ? of("model") : "";
}

/** 이 컴퓨터의 하네스가 지금 쓸 수 있는 모델로 맞춘 인자(node/model-line.ts). 모델을 정하지 않은 Codex 위탁도 설정에 적힌 모델이 없어졌으면 바꾼다. */
function settleModel(harness: string, flags: string[], bin: string[], o: { cwd: string; env: NodeJS.ProcessEnv }): { flags: string[]; model: string } {
  const at = flags.indexOf("--model"), codex = harness === "codex", want = at >= 0 ? flags[at + 1]! : codex ? configuredModel(o.env) : "";
  if (!want || !Object.hasOwn(MODEL_LIST, harness)) return { flags, model: "" };
  //  로그인을 어디서 읽을지도 이 설정에 있다 — 돌릴 때와 같은 로그인으로 묻는다.
  const set = codex ? flags.flatMap((f, i) => (f === "-c" || f === "--config" ? [f, flags[i + 1]!] : [])) : [];
  const model = newestModel(want, listModels(cp, bin, [...set, ...MODEL_LIST[harness]!], o));
  if (at < 0) return { flags: model && model !== want ? ["--model", model, ...flags] : flags, model: model || want };
  return { flags: [...flags.slice(0, at), ...(model ? ["--model", model] : []), ...flags.slice(at + 2)], model };
}

/** 하네스를 한 번 돌리고 알린 뒤 이 프로세스를 끝낸다. 성공 · 취소면 0, 실패면 1 — 판의 셸이 그 수로 남을지 정한다(node/work-pane). */
export async function runWork(job: WorkJob): Promise<void> {
  const at = JSON.parse(process.env[WORK_AT_ENV] ?? "") as WorkAt, w = job.work, spec = HEADLESS[w.harness];
  const file = (name: string): string => path.join(at.taskDir, name), stream = file("stream.jsonl"), prompt = file("prompt.txt");
  const env: NodeJS.ProcessEnv = { ...process.env, ...w.env }, mark = `LVLY_JOB_MARK=${crypto.randomUUID()}`;
  for (const k of Object.keys(env)) if (k === WORK_AT_ENV || k.startsWith("LVLY_JOB_")) delete env[k];
  env.LVLY_JOB_MARK = mark.slice(mark.indexOf("=") + 1);

  // ── 게이트웨이에 말하기 ──
  /** 200 이면 답, 410(끝난 작업)이면 gone, 그 밖(끊김 · 5xx · 받지 않음)은 null — 다시 말할 것이다. */
  const send = (kind: string, body: unknown): Promise<Record<string, unknown> | null> => new Promise((ok) => {
    const q = http.request({
      host: "127.0.0.1", port: at.port, path: `/api/agent-jobs/${job.id}/${kind}`, method: "POST", timeout: 20_000, agent: false,
      headers: { authorization: `Bearer ${job.secret}`, "content-type": "application/json", ...(at.tenant ? { "x-lively-workspace": at.tenant } : {}) },
    }, (r) => {
      let b = ""; r.setEncoding("utf8"); r.on("data", (d: string) => { b += d; }); r.on("error", () => ok(null)); r.on("close", () => ok(null));
      r.on("end", () => {
        if (r.statusCode !== 200) return ok(r.statusCode === 410 ? { gone: true } : null);
        try { ok(JSON.parse(b) as Record<string, unknown>); } catch { ok({}); }
      });
    });
    q.on("timeout", () => q.destroy()); q.on("error", () => ok(null)); q.end(JSON.stringify(body));
  });

  // ── 끊기 ──
  let child = null as cp.ChildProcess | null, stopped = null as WorkStop | null, over = false;
  const kill = (s: NodeJS.Signals): void => {
    try {
      if (!child?.pid) return;
      if (WIN) cp.execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
      else process.kill(-child.pid, s);
    } catch { /* 이미 끝났다 */ }
  };
  const stop = (why: WorkStop): void => {
    if (stopped) return;
    stopped = why;
    kill(why === "closed" ? "SIGKILL" : "SIGTERM");
    setTimeout(() => kill("SIGKILL"), 10_000).unref();
  };
  for (const s of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.on(s, () => stop("closed"));

  // ── 박동과, 빌린 토큰 바꾸기 ──
  //  곧 끝나는 토큰(claude.until)을 빌린 판만 하네스의 입력을 열어 둔다. 끝나기 조금 전과 거절당한 순간에 새 토큰을 청해 입력으로 바꿔 넣는다(규칙과 실측은 runner.ts #6745).
  const live = !!w.claude && (w.claude.until ?? 0) > 0;
  let token = w.claude?.token ?? null, until = w.claude?.until ?? 0, refused = false, deniedAt = 0, askedAt = 0, same = 0, none = false, revived = 0, closing = false, beating = false;
  const wants = (): boolean => live && !!child && !closing && (refused || (until > 0 && Date.now() > until - RENEW_BEFORE_MS)) && Date.now() - askedAt >= (refused ? 900 : 20_000);
  const say = (m: Record<string, unknown>): void => { child?.stdin?.write(JSON.stringify(m) + "\n"); };
  const ask = (text: string): void => say({ type: "user", message: { role: "user", content: text } });
  const beat = async (): Promise<void> => {
    if (beating) return;
    beating = true;
    const renew = wants(); if (renew) askedAt = Date.now();
    const r = await send("tick", renew ? { renew: true } : {});
    beating = false;
    if (r?.gone || r?.cancel === true) { over ||= !!r.gone; return stop("canceled"); }
    if (!renew || !r) return;
    if (r.token_gone === true) none = true;
    if (typeof r.token !== "string" || !r.token || closing) return;
    until = Number(r.token_until) || 0;
    if (r.token === token) { same++; return; }   // 거절당한 그 토큰이다 — 중앙에도 새것이 아직 없다
    say({ type: "update_environment_variables", variables: { CLAUDE_CODE_OAUTH_TOKEN: r.token } });
    token = r.token; refused = false; same = 0;
  };
  /** 토큰이 끊겨 실패한 턴을 이어 갈 수 있나 — 새 토큰이 이미 왔거나 곧 오면 된다. 다른 까닭의 실패 · 줄 토큰이 없다는 답 · 같은 토큰만 되풀이하는 답이면 아니다. */
  const revive = async (said: unknown): Promise<boolean> => {
    if (closing || stopped || revived >= 5 || Date.now() - deniedAt > 5000 || !/authenticat|oauth|\/login/i.test(String(said ?? ""))) return false;
    const by = Date.now() + REVIVE_MS; same = 0;
    while (refused && !stopped && !none && same < 4 && Date.now() < by) { await nap(1000); if (refused) await beat(); }
    if (refused || stopped) return false;
    revived++; return true;
  };
  const endInput = (): void => { if (!closing) { closing = true; child?.stdin?.end(); } };
  let waiting = false, lastFailed = false;
  const onLine = (line: string): void => {
    let e: Record<string, unknown>; try { e = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    if (e.type === "system" && e.error_status === 401) { deniedAt = Date.now(); refused = true; }
    if (e.type !== "result") return;
    lastFailed = e.is_error === true;
    if (!lastFailed) return endInput();
    if (waiting) return;
    waiting = true;
    void revive(e.result).then((go) => { waiting = false; if (go) ask(CARRY_ON); else endInput(); });
  };
  /** 스트림에 새로 적힌 줄을 읽는다 — 입력을 열어 둔 판만 본다. */
  const seen = { fd: -1, at: 0, rest: "", text: new StringDecoder("utf8") };
  const follow = (): void => {
    if (!live || !child) return;
    if (seen.fd < 0) seen.fd = fs.openSync(stream, "r");
    const buf = Buffer.alloc(256 * 1024);
    for (let n = 0; (n = fs.readSync(seen.fd, buf, 0, buf.length, seen.at)) > 0;) {
      seen.at += n;
      const lines = (seen.rest + seen.text.write(buf.subarray(0, n))).split("\n");
      seen.rest = lines.pop() ?? "";
      for (const l of lines) if (l.trim()) onLine(l);
    }
    if (wants()) void beat();
  };

  // ── 띄우기 ──
  const began = Date.now(), ticker = setInterval(() => {
    if (child && !stopped && w.stallMs > 0 && Date.now() - began > w.stallMs && !sizeOf(stream)) stop("stall");
    void beat();
  }, job.tickMs), watch = setInterval(follow, 250), deadline = setTimeout(() => stop("timeout"), w.timeoutMs);
  let dir = "", home = null as { ch: string; src: string } | null, exit = 127, why = "", mine = -1, model = "";
  try {
    const out = fs.openSync(stream, "w"); mine = fs.fstatSync(out).ino;
    const err = fs.openSync(file("stderr.log"), "w");
    if (!spec) throw new Error(`위탁을 지원하지 않는 하네스입니다: ${w.harness}`);
    if (!w.prompt.trim()) throw new Error("지시가 비어 있습니다");
    //  인자 하나의 상한을 넘긴 채 띄우면 하네스가 실행조차 되지 않고 까닭이 «spawn E2BIG» 뿐이다.
    const long = spec.promptViaArgv ? Buffer.byteLength(w.prompt) : 0;
    if (long > ARGV_PROMPT_MAX) throw new Error(`지시가 너무 깁니다(${long.toLocaleString()}B, 상한 ${ARGV_PROMPT_MAX.toLocaleString()}B). ${w.harness} 는 지시를 실행 인자로만 받습니다. 지시를 줄이거나 claude 나 codex 에 맡기세요.`);
    if (!fs.existsSync(at.workspace)) throw new Error(`작업 폴더가 없습니다: ${at.workspace}`);
    fs.writeFileSync(prompt, w.prompt, { mode: 0o660 });
    if (w.codex) {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-work-"));   // 0700
      const login = path.join(dir, "login"); fs.writeFileSync(login, w.codex.login, { mode: 0o600 });
      const r = cp.spawnSync("sh", ["-c", w.codex.open], { env: { ...env, LV_LOGIN: login }, encoding: "utf8", timeout: 60_000 }), [ch, src] = (r.stdout ?? "").split("\n");
      if (r.status !== 0 || !ch) throw new Error(`빌린 Codex 로그인을 준비하지 못했습니다: ${(r.stderr ?? "").trim().slice(-300) || r.error?.message || r.status}`);
      home = { ch, src: src ?? "" }; env.CODEX_HOME = ch; env.LIVELY_NO_AUTO_UPDATE = "1";
    }
    const use = settleModel(w.harness, w.flags, at.bin, { cwd: at.workspace, env }); model = use.model;
    const argv = [...at.bin, ...spec.argv(use.flags, prompt, w.prompt), ...(live ? ["--input-format", "stream-json"] : [])];
    const input = live ? "pipe" : spec.stdin ? fs.openSync(prompt, "r") : "ignore";
    //  윈도우의 하네스는 파일 번호로 받지 못한다 — 거기서만 환경으로 준다.
    const fd = !!token && !WIN;
    if (token) { if (fd) env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR = String(TOKEN_FD); else env.CLAUDE_CODE_OAUTH_TOKEN = token; }
    if (stopped) throw new Error("띄우기 전에 멈췄습니다");
    const p = child = cp.spawn(argv[0]!, argv.slice(1), { cwd: at.workspace, env, stdio: [input, out, err, ...(fd ? ["ignore" as const, "pipe" as const] : [])], detached: !WIN, windowsHide: true });
    const ended = new Promise<number>((ok, no) => {
      p.once("error", no);
      p.once("exit", (code, sig) => ok(code ?? 128 + (os.constants.signals[sig as NodeJS.Signals] ?? 0)));
    });
    if (fd) { const t = p.stdio[TOKEN_FD] as NodeJS.WritableStream; t.on("error", () => { /* 하네스가 읽기 전에 끝났다 */ }); t.end(token!); }
    if (live) { p.stdin!.on("error", () => { /* 하네스가 끝났다 */ }); ask(w.prompt); }
    exit = await ended;
    follow();
    //  입력을 줄로 받는 하네스는 턴이 실패해도 0 으로 끝날 수 있다.
    if (live && lastFailed && exit === 0) exit = 1;
  } catch (e) { why = (e as Error)?.message ?? String(e); }

  // ── 끝 ──
  closing = true; clearTimeout(deadline); clearInterval(watch);
  if (stopped) { kill("SIGKILL"); killMarked(mark); }   // 스스로 끝난 판이 켜 둔 것(서버 …)은 그대로 둔다 — 시킨 일일 수 있다
  child = null;
  if (home) cp.spawnSync("sh", ["-c", w.codex!.close], { env: { ...process.env, LV_CH: home.ch, LV_SRC: home.src }, stdio: "ignore", timeout: 60_000 });
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  const text = tailOf(stream, STREAM_MAX), trace = readTrace({ head: text.slice(0, 256 * 1024), tail: text.slice(-64 * 1024) }, w.harness);
  const report: WorkReport = {
    exit, stop: stopped, summary: extractResult(text, w.harness).slice(0, SUMMARY_CAP), failure: extractFailure(text, w.harness), said: trace.stop, conversation: trace.conversation,
    error: (why || tailOf(file("stderr.log"), 16 * 1024)).slice(-2048), metrics: tryRunMetrics(text, w.harness, model), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
  };
  //  다음 판이 이 폴더를 이어받았으면(스트림이 제 것이 아니다) 적지 않는다 — 그 판이 끝난 것으로 읽힌다.
  try { if (fs.statSync(stream).ino === mine) fs.writeFileSync(file("exit"), `${exit}\n`); } catch { /* 로그를 보는 쪽이 끝을 늦게 안다 */ }
  //  게이트웨이가 다시 뜨는 동안 끝날 수 있다. 여기서 놓치면 다 한 일이 «응답 없음» 으로 끝나 처음부터 다시 돈다 — 한 시간쯤 다시 말하고, 그동안 박동도 이어 간다.
  let told = over, clean = over || report.stop === "canceled" || (exit === 0 && !report.stop);
  for (let n = 0; !told && n < (report.stop === "closed" ? 3 : 140); n++) {
    const r = await send("result", { exit_code: exit, conversation_id: report.conversation, work: report });
    if (r?.gone || over) clean = told = true;   // 게이트웨이가 먼저 끝낸 작업이다 — 남아 있을 까닭이 없다
    else if (r) told = true;
    else await nap(job.tickMs * (n < 24 ? 1 : 6));
  }
  clearInterval(ticker);
  process.exit(clean ? 0 : 1);
}
