// 이 컴퓨터(노드)에서 도는 에이전트 작업의 판(#6667) — 작업 컨테이너와 같은 판(agent-jobs/runner 의 BOOT_SOURCE)을 이 컴퓨터의 tmux 에 띄운다. 다른 것은 둘이다:
//  ① 판은 루프백으로만 말한다 — 같은 프로세스 안에 작은 중계를 두어 그 작업의 보고만 게이트웨이로 잇는다(노드 에이전트가 다시 떠도 판은 그대로 말한다).
//  ② 컨테이너가 없어 끝내기가 프로그램을 함께 거두지 않는다 — 판이 스스로 거둔다(runner killStrays · 끊는 신호).
//  이 컴퓨터의 OS 계정으로 돈다: 그 계정이 할 수 있는 일(gh · 키체인 · 파일)을 에이전트의 셸도 할 수 있다. 어느 컴퓨터에서 돌지는 에이전트의 책임자가 정하고 게이트웨이가 띄울 때마다 다시 본다.
//  부트 비밀은 명령줄 · 환경에 싣지 않는다 — 0600 파일로 두고 판이 읽자마자 지운다(위탁의 자격 파일과 같은 원칙 · #4422).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BOOT_SOURCE, JOB_BOOT_ENV, JOB_DIR_ENV, JOB_HARNESS_ENV, JOB_ID_ENV, JOB_PORT_ENV, JOB_WS_ENV } from "../agent-jobs/runner.js";
import { tmux } from "../terminal/tmux-exec.js";
import { PANE_LOCALE, paneLaunchArgv, seatArgv } from "../terminal/catalog.js";
import { winLaunchFs } from "../terminal/sessions.js";
import { resolveWinLaunchArgv } from "../terminal/win-launch.js";
import { SESSION_KIND_ENV } from "../sessions/session-kind.js";

export interface JobPaneInput {
  jobId: number; sessionId: string; boot: string; gatewayUrl: string; workspace?: string | null;
  /** 그 에이전트와, 그 대화만의 폴더에서 돌면 대화 번호. */
  agentKey: string; conversation?: string | null; label?: string | null;
}
const SESSION_RE = /^job-([1-9][0-9]{0,15})-[0-9a-f]{8}$/, KEY_RE = /^[a-z][a-z0-9-]{1,39}$/, CONV_RE = /^c[1-9][0-9]{0,14}$/;
/** 바깥 주소는 https 만 — 비밀이 평문으로 나가지 않게. 이 컴퓨터 안의 게이트웨이(개발 · 셀프호스트)만 http 다. */
const GATEWAY_RE = /^(https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:[0-9]{1,5})?)$/i;
const IDLE_MS = 14 * 24 * 3600_000;

export const agentsRoot = (home: string = os.homedir()): string => path.join(home, "workspace", "agents");
/** 그 에이전트의 작업 폴더 — 사람이 함께 볼 수 있는 자리다. 대화만의 폴더는 두 주를 쉬면 지운다(대화 기록을 보관하는 기본 기간과 같다). */
export const jobDirOf = (agentKey: string, conversation: string | null, root: string = agentsRoot()): string =>
  (conversation ? path.join(root, ".conversations", `${agentKey}-${conversation}`) : path.join(root, agentKey));

/** 판 프로그램이 연 중계의 포트가 들어갈 자리표 — 포트는 판이 떠야 정해진다. */
export const PANE_PORT = "{{LVLY_PORT}}";
export interface PaneConf {
  jobId: number;
  /** 보고를 받을 게이트웨이 — 이 작업의 보고만 잇는다. */
  gateway: string;
  /** 부트에 줄 환경. 빈 값은 싣지 않는다. */
  env: Record<string, string | null>;
  /** 부트(BOOT_SOURCE). */
  source: string;
  /** 이 파일 말고도 읽자마자 지울 것. */
  drop?: string[];
}
/** 판 프로그램 — 받은 것(argv[2] 의 PaneConf)을 읽고 지운 뒤, 중계를 열고 부트를 같은 프로세스에서 돌린다. 위탁의 판(work-pane)도 쓴다. */
export const PANE_SOURCE = `"use strict";
const fs = require("fs"), http = require("http"), https = require("https");
const C = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); for (const f of [process.argv[2], ...(C.drop || [])]) fs.rmSync(f, { force: true });
const to = new URL(C.gateway), lib = to.protocol === "https:" ? https : http, mine = new RegExp("^/api/agent-jobs/" + Number(C.jobId) + "/[a-z-]+$");
const srv = http.createServer((q, r) => {
  if (!mine.test(String(q.url))) { r.writeHead(404); return r.end(); }
  const p = lib.request({ hostname: to.hostname, port: to.port || undefined, path: q.url, method: q.method, headers: Object.assign({}, q.headers, { host: to.host }) }, (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); });
  p.on("error", () => r.destroy()); r.on("close", () => p.destroy()); q.pipe(p);
});
srv.listen(0, "127.0.0.1", () => {
  // 이 판 프로세스의 환경이다(노드 에이전트의 것이 아니다) — 부트가 읽고 지운다. 명령줄 · 처음 환경에 없으니 프로세스 목록에도 보이지 않는다.
  for (const [k, v] of Object.entries(C.env)) if (v) process.env[k] = v.split("${PANE_PORT}").join(String(srv.address().port));
  new Function("require", C.source)(require);
});
`;

export interface JobPaneDeps {
  tmux(args: string[]): Promise<unknown>; home: string; node: string; now(): number; platform?: string;
  /** 하네스의 실행 파일 — 윈도우는 이름만으로 띄울 수 없어(npm 이 깐 것은 .cmd 껍데기다) 사람 세션과 같은 자로 찾는다. */
  harness?(): string[] | null;
}
const live = (): JobPaneDeps => ({ tmux, home: os.homedir(), node: process.execPath, now: () => Date.now(),
  harness: () => (process.platform === "win32" ? resolveWinLaunchArgv(["claude"], process.env, winLaunchFs) : null) });
/** 이 판에서 갈라져 나간 프로그램까지 함께 멈추고 끝낼 표식(proc-control marked). */
export const JOB_SESSION_ENV = "LVLY_JOB_SESSION";

/** 띄우기 전에 받은 값의 꼴을 본다 — 명령과 경로에 들어가는 값이다(격리 실행의 판 guest-job.ts 도 같은 자로 본다). */
export function checkJobPane(i: Pick<JobPaneInput, "jobId" | "sessionId" | "boot" | "agentKey" | "conversation">): { conversation: string | null } {
  const m = SESSION_RE.exec(String(i.sessionId));
  if (!m || Number(m[1]) !== i.jobId) throw new Error("작업 세션 id 꼴이 아닙니다");
  if (!KEY_RE.test(String(i.agentKey))) throw new Error("에이전트 key 꼴이 아닙니다");
  const conversation = i.conversation ?? null;
  if (conversation !== null && !CONV_RE.test(conversation)) throw new Error("대화 번호 꼴이 아닙니다");
  if (!i.boot) throw new Error("부트 비밀이 없습니다");
  return { conversation };
}
export async function spawnJobPane(i: JobPaneInput, d: JobPaneDeps = live()): Promise<{ sessionId: string; dir: string }> {
  const { conversation } = checkJobPane(i);
  const gateway = String(i.gatewayUrl).replace(/\/+$/, "");
  if (!GATEWAY_RE.test(gateway)) throw new Error("게이트웨이 주소가 https 가 아닙니다");
  const root = agentsRoot(d.home), dir = jobDirOf(i.agentKey, conversation, root), run = path.join(d.home, ".lively", "agent-jobs");
  await fs.mkdir(dir, { recursive: true }); await fs.mkdir(run, { recursive: true, mode: 0o700 });
  if (conversation) { const t = new Date(d.now()); await fs.utimes(dir, t, t); void pruneIdle(path.dirname(dir), d.now()); }
  const program = path.join(run, "pane.cjs"), conf = path.join(run, `${i.sessionId}.json`);
  await fs.writeFile(program, PANE_SOURCE, { mode: 0o600 });
  const harness = d.harness?.() ?? null, env = { [JOB_ID_ENV]: String(i.jobId), [JOB_BOOT_ENV]: i.boot, [JOB_PORT_ENV]: PANE_PORT, [JOB_DIR_ENV]: dir, [JOB_WS_ENV]: i.workspace ?? null, [JOB_HARNESS_ENV]: harness && JSON.stringify(harness) };
  await fs.writeFile(conf, JSON.stringify({ jobId: i.jobId, gateway, env, source: BOOT_SOURCE } satisfies PaneConf), { mode: 0o600 });
  const q = (v: string): string => `'${v.replaceAll("'", "'\"'\"'")}'`;
  const args = ["new-session", "-d", "-s", i.sessionId, "-x", "200", "-y", "50", "-e", `LANG=${PANE_LOCALE}`, "-e", `LC_CTYPE=${PANE_LOCALE}`, "-e", `LC_ALL=${PANE_LOCALE}`,
    //  사람의 작업 세션이 아니다 — 사람 세션만 보는 훅 · 이름 짓기가 스스로 비켜선다(모르는 값은 사람으로 읽히므로 있는 값만 쓴다 — sessions/session-kind).
    "-e", `${SESSION_KIND_ENV}=task`, "-e", `${JOB_SESSION_ENV}=${i.sessionId}`, "-c", dir,
    //  #6704 — 연결이 끊기면 통째로 멈췄다 이을 수 있는 모양으로 띄운다(catalog.seatArgv). 윈도우에는 sh 가 없다(경계 `--` 는 paneLaunchArgv 의 머리말).
    ...((d.platform ?? process.platform) === "win32" ? paneLaunchArgv([d.node, program, conf], "win32") : seatArgv(["sh", "-lc", `exec ${q(d.node)} ${q(program)} ${q(conf)}`]))];
  try { await d.tmux(args); } catch (e) { await fs.rm(conf, { force: true }).catch(() => undefined); throw e; }
  return { sessionId: i.sessionId, dir };
}

/** 판을 끊는다 — 판이 끊는 신호를 받아 에이전트가 켜 둔 프로그램까지 거둔다. 이미 없으면 조용히. */
export async function stopJobPane(sessionId: string, d: Pick<JobPaneDeps, "tmux"> = live()): Promise<{ ok: true }> {
  if (!SESSION_RE.test(String(sessionId))) throw new Error("작업 세션 id 꼴이 아닙니다");
  try { await d.tmux(["kill-session", "-t", sessionId]); }
  catch (e) { if (!/can't find session|no server running|session not found/i.test(String((e as Error)?.message ?? e))) throw e; }
  return { ok: true };
}

/**
 * 오래 쉰 «그 대화만의 폴더» 를 지운다 — 마지막으로 쓴 때는 폴더의 시각이다(띄울 때마다 새로 적으므로 지금 쓰는 것은 걸리지 않는다).
 *  판 띄우기를 기다리게 하지 않는다(큰 폴더는 오래 걸린다). 여기는 그 사람의 컴퓨터이고 노드 · 에이전트 · 사람이 같은 계정이라, 서버의 브로커처럼 권한의 경계를 지킬 일은 없다.
 */
export async function pruneIdle(root: string, now: number): Promise<void> {
  for (const n of await fs.readdir(root).catch(() => [] as string[])) {
    const p = path.join(root, n);
    if (!/^[a-z][a-z0-9-]*-c[1-9][0-9]*$/.test(n)) continue;
    const s = await fs.lstat(p).catch(() => null);
    if (s?.isDirectory() && now - s.mtimeMs > IDLE_MS) await fs.rm(p, { recursive: true, force: true }).catch((e) => console.warn(`[node] 쉰 대화의 폴더를 지우지 못했다: ${p}: ${(e as Error)?.message ?? e}`));
  }
}
