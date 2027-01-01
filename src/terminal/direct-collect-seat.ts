// 직접 수집의 실행과 회수. 호출자는 DB 실행 행에서 워크스페이스·구성원 소유권을 확인하고 결과를 저장한 뒤 회수한다.
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { execTopology } from "../exec-topology.js";
import { HttpError } from "../http-error.js";
import { callTaskOp, lastEndLine, sandboxAvailable, sandboxDataRoot, sandboxOpSock } from "../node/sandbox-task.js";
import { localTaskFs, type TaskRead, type TaskReadReq } from "../node/tasks.js";
import { readDirectJob, readDirectOutput, type DirectJob, type DirectOutput } from "../org/collect/direct/job.js";
import { planProviderOf } from "../org/collect/run-provider.js";
import { currentTenant } from "../org/tenant-context.js";
import { loginHomeOf } from "./ai-login-run.js";
import { tenantSlug } from "./catalog.js";
import { borrowDirectCollectLogin } from "./direct-collect-login.js";
import { memberSlug, resolveMemberOsUser } from "./terminal-isolation.js";
import { memberNodeJson } from "./terminal-member-fs.js";

const PROFILE = "collect";
const MARK = "c";
const ATTEMPT = 1;
const EXIT_GRACE_SEC = 30;
const LAUNCH_WAIT_MS = 45_000;
const STAGING_MS = 60_000;
const META_MAX = 4096;
const OUTPUT_MAX = 24 * 1024 * 1024;  // 종전 수집 원문과 같은 읽기 상한
const MAX_JOB_BYTES = 4 * 1024 * 1024; // lvly-cloud collect 프로필의 입력 합계 상한
export const DIRECT_COLLECT_MANAGED_MAX_JOB_SEC = 1800 - EXIT_GRACE_SEC;

export type DirectCollectSeatState =
  | { state: "missing" | "running" | "unknown" }
  | { state: "done"; output: DirectOutput; exit: number | null; reason?: string };

/** op 응답이 유실됐고 실행 성립 여부도 아직 확인되지 않았다. 호출자가 DB 행을 유지하면 조회로 이어받을 수 있다. */
export class DirectCollectStartUnconfirmedError extends HttpError {
  constructor() { super(503, "직접 수집이 시작됐는지 아직 확인하지 못했습니다"); }
}

type Harness = "claude" | "codex";
type Mode = "managed" | "local" | "unavailable";
type LaunchGuard = <T>(launch: () => Promise<T>) => Promise<T>;
const jobTimeout = (mode: Mode, sec: number): number => mode === "managed" ? Math.min(sec, DIRECT_COLLECT_MANAGED_MAX_JOB_SEC) : sec;
interface Workspace { slug: string | null; id: string | null }
interface Coordinates { slug: string; taskId: number; unit: string; dir: string; digest: string }
interface Meta { nonce: string; harness: Harness; created: number }

interface SeatDeps {
  mode(): Mode;
  workspace(): Workspace;
  root(): string;
  sandboxAvailable(): boolean;
  op: typeof callTaskOp;
  readMany: typeof localTaskFs.readMany;
  runner(): Promise<Buffer>;
  ownerHome(user: LivelyUser): Promise<{ osUser: string; home: string } | null>;
  login: typeof borrowDirectCollectLogin;
  member: typeof memberNodeJson;
  now(): number;
}

function configuredMode(checkOpSocket: boolean): Mode {
  const t = execTopology();
  if (t.sessionHost === "node") return "unavailable";
  if (t.hooks.sessionEnsure || process.env.LIVELY_CODE_ROOT || (checkOpSocket && existsSync(sandboxOpSock()))) return "managed";
  return t.storage === "colocated" && t.sessionHost === "local" ? "local" : "unavailable";
}

/**
 * (#6533) 실제 매니지드 배포인가 — 세션을 CP 가 보장하는 자리(세션 보장 훅 · 코드 루트). 실행기 소켓 파일만 있는 셀프호스트 박스는 아니다.
 *  매니지드에서는 그 사람의 접근 토큰만 빌려 CP 수집 샌드박스에서 돌린다(갱신 토큰은 그 사람 홈에 남는다).
 *  윤상민 2026-12-17: «매니지드에서 되게해 … 이거는 유저가 EC2 띄워서 자동화 만든 거랑 똑같은 구조임. 그래서 약관 상 ㄱㅊ음».
 */
export function managedDirectCollection(): boolean {
  const t = execTopology();
  return t.sessionHost !== "node" && !!(t.hooks.sessionEnsure || process.env.LIVELY_CODE_ROOT);
}

const defaults: SeatDeps = {
  mode: () => configuredMode(true),
  workspace: () => ({ slug: tenantSlug(), id: currentTenant()?.id ?? null }),
  root: sandboxDataRoot,
  sandboxAvailable,
  op: callTaskOp,
  readMany: (reqs) => localTaskFs.readMany(reqs),
  runner: () => readFile(new URL("../../dist/collect-runner.mjs", import.meta.url)),
  async ownerHome(user) {
    const osUser = await resolveMemberOsUser(memberSlug(user.userId));
    return osUser ? { osUser, home: loginHomeOf(osUser) } : null;
  },
  login: borrowDirectCollectLogin,
  member: memberNodeJson,
  now: Date.now,
};

const rec = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
function parseMeta(read: TaskRead | null | undefined): Record<string, unknown> | null {
  if (!read || read.size !== read.buf.length || read.size > META_MAX) return null;
  try { return rec(JSON.parse(read.buf.toString("utf8"))); } catch { return null; }
}

function managedCoords(slug: string, digest: string, root: string): Coordinates {
  // op는 16자리 이하의 양의 정수 id를 받는다. 나머지 실행 식별자는 nonce 앞부분으로 확인한다.
  const taskId = Number.parseInt(digest.slice(0, 13), 16) + 1;
  const suffix = `${taskId}-${MARK}${ATTEMPT}`;
  return { slug, taskId, unit: `lvly-task-${slug}-${suffix}`, dir: path.join(root, slug, suffix), digest };
}
const noncePrefix = (digest: string): string => digest.slice(13, 45);
const freshNonce = (digest: string): string => noncePrefix(digest) + randomBytes(16).toString("hex");
const outFile = (c: Coordinates, name: string): string => path.join(c.dir, "out", name);
const metaRead = (c: Coordinates) => ({ key: "meta", path: outFile(c, "meta.json"), max: META_MAX });
const readExitCode = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255 ? value : null;
// 연결 또는 실행기 기동 자체가 거절된 오류는 요청 본문이 전달되기 전에 난다.
const launchUndelivered = (code: unknown): boolean =>
  code === "ENOENT" || code === "ECONNREFUSED" || code === "EACCES" || code === "EPERM" || code === "ENOTSOCK";

async function pathAbsent(file: string): Promise<boolean> {
  try { await lstat(file); return false; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

/** 공용 task_fs의 null은 부재와 실패를 함께 뜻한다. 부재를 확인하지 못하면 종결에 쓰지 않는다. */
async function managedFiles(d: SeatDeps, requests: TaskReadReq[]): Promise<Record<string, TaskRead | null>> {
  const files = await d.readMany(requests);
  for (const r of requests) {
    const file = files[r.key];
    if (file === null && await pathAbsent(r.path)) continue;
    if (!file || file.buf.length !== Math.min(file.size, r.max)) throw new Error("직접 수집 실행 파일 읽기 실패");
  }
  return files;
}

type ManagedMeta = { state: "empty" | "unknown" | "foreign" } | { state: "owned"; meta: Meta };
async function readManagedMeta(c: Coordinates, d: SeatDeps): Promise<ManagedMeta> {
  const { meta: file } = await managedFiles(d, [metaRead(c)]);
  if (file === null) return { state: "empty" };
  const m = parseMeta(file);
  if (m?.v !== 1 || m.unit !== c.unit || m.slug !== c.slug || m.task_id !== c.taskId || m.attempt !== ATTEMPT
      || m.profile !== PROFILE || m.mark !== MARK || (m.harness !== "claude" && m.harness !== "codex")
      || typeof m.nonce !== "string" || !/^[0-9a-f]{64}$/.test(m.nonce) || typeof m.created_at !== "string") return { state: "unknown" };
  const created = Date.parse(m.created_at);
  if (!Number.isFinite(created)) return { state: "unknown" };
  if (!m.nonce.startsWith(noncePrefix(c.digest))) return { state: "foreign" };
  return { state: "owned", meta: { nonce: m.nonce, harness: m.harness, created } };
}

type End = NonNullable<ReturnType<typeof lastEndLine>>;
type Observation =
  | { state: "empty" | "unknown" | "foreign" }
  | { state: "staging" | "live"; meta: Meta }
  | { state: "ended"; meta: Meta; end: End | null };

function endOf(tail: TaskRead, meta: Meta): End | null {
  // 꼬리의 첫 줄은 중간부터 읽었을 수 있고, 마지막 개행 전까지만 완성된 줄이다.
  let b = tail.buf;
  if (tail.size > b.length) b = b.subarray(b.indexOf(10) + 1);
  return lastEndLine(b.subarray(0, Math.max(0, b.lastIndexOf(10) + 1)).toString("utf8"), meta.nonce);
}

async function managedObserve(c: Coordinates, d: SeatDeps): Promise<Observation> {
  const readEnd = async (meta: Meta) => {
    const { tail } = await managedFiles(d, [{ key: "tail", path: outFile(c, "stream.jsonl"), max: 8192, tail: true }]);
    // op는 스트림을 메타보다 먼저 만든다. 둘의 관측이 어긋나면 다시 읽어야 한다.
    if (!tail) throw new Error("직접 수집 종료 스트림을 확인하지 못했습니다");
    return endOf(tail, meta);
  };
  const first = await readManagedMeta(c, d);
  if (first.state === "foreign" || first.state === "unknown") return { state: first.state };
  const m = first.state === "owned" ? first.meta : null;
  const end = m && await readEnd(m);
  if (end) return { state: "ended", meta: m, end };
  const st = await d.op({ op: "status", unit: c.unit }, {}, { timeoutMs: 5000 });
  if (!st.ok || st.unit !== c.unit) return { state: "unknown" };
  const live = st.load === "loaded" && typeof st.active === "string" && ["active", "activating", "deactivating", "reloading"].includes(st.active);
  const gone = st.load === "not-found" && st.active === "inactive";
  const failed = st.load === "loaded" && st.active === "failed";
  const inactive = st.load === "loaded" && st.active === "inactive";
  if (!live && !gone && !failed && !inactive) return { state: "unknown" };
  if (live && m) return { state: "live", meta: m };
  // status가 끝을 봤다면 종료 줄을 다시 읽는다. 앞의 파일 조회와 상태 조회 사이에 붙었을 수 있다.
  const last = await readManagedMeta(c, d);
  if (last.state !== "owned") {
    if (!m && gone && last.state === "empty" && await pathAbsent(c.dir)) return { state: "empty" };
    return { state: "unknown" };
  }
  const meta = last.meta;
  if (m && m.nonce !== meta.nonce) return { state: "unknown" };
  const lastEnd = await readEnd(meta);
  if (lastEnd || failed || ((gone || inactive) && d.now() - meta.created >= STAGING_MS)) {
    return { state: "ended", meta, end: lastEnd };
  }
  return { state: live ? "live" : "staging", meta };
}

const emptyOutput = (): DirectOutput => ({ files: [], summary: null, truncated: true });
const lost = (): DirectCollectSeatState => ({
  state: "done", exit: null, output: emptyOutput(), reason: "직접 수집의 종료 기록을 확인하지 못했습니다",
});

function completed(stream: Buffer, clipped: boolean, exit: number | null, result: unknown): DirectCollectSeatState {
  const lastNl = stream.lastIndexOf(10) + 1;
  const output = readDirectOutput(stream.subarray(0, lastNl).toString("utf8"));
  output.truncated ||= clipped || lastNl !== stream.length || exit !== 0 || result !== "success";
  const reason = result === "timeout" ? "직접 수집이 실행 시간 상한을 넘었습니다"
    : result === "oom-kill" ? "직접 수집이 메모리 상한을 넘었습니다"
    : result === "canceled" ? "직접 수집 실행을 중단했습니다"
    : exit !== 0 || result !== "success" ? "직접 수집 실행이 실패했습니다"
    : output.truncated ? "직접 수집의 전체 출력을 확인하지 못했습니다" : undefined;
  return { state: "done", output, exit, ...(reason ? { reason } : {}) };
}

async function readManaged(c: Coordinates, d: SeatDeps): Promise<DirectCollectSeatState> {
  const st = await managedObserve(c, d);
  if (st.state === "empty" || st.state === "foreign") return { state: "missing" };
  if (st.state === "live") return { state: "running" };
  if (st.state !== "ended") return { state: "unknown" };
  if (!st.end) return lost();
  const { stream } = await managedFiles(d, [
    { key: "stream", path: outFile(c, "stream.jsonl"), max: OUTPUT_MAX },
  ]);
  const checked = await readManagedMeta(c, d);
  if (!stream || checked.state !== "owned" || checked.meta.nonce !== st.meta.nonce) return { state: "unknown" };
  const exit = st.end.exit_code === "exited" && /^(0|[1-9]\d{0,2})$/.test(st.end.exit_status) ? readExitCode(Number(st.end.exit_status)) : null;
  return completed(stream.buf, stream.size > stream.buf.length, exit, st.end.result);
}

// 셀프호스트의 파일 작업과 실행 감독은 모두 box-spawn으로 내려간 구성원 UID에서 한다.
// 종료는 PID 추정으로 신호를 보내지 않고, 그 실행의 nonce가 적힌 취소 파일을 감독 프로세스가 받는다.
const LOCAL_JS = String.raw`
const fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");
const O = fs.constants;
const file = (dir, name) => path.join(dir, name);
const json = (v) => process.stdout.write(JSON.stringify(v));
const stat = (p) => {
  try { return fs.lstatSync(p); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
};
const folder = (p, make, privateDir) => {
  if (make) try { fs.mkdirSync(p, { mode: 0o700 }); } catch (e) { if (e.code !== "EEXIST") throw e; }
  const s = stat(p);
  if (s && (!s.isDirectory() || s.uid !== process.getuid() || (privateDir && (s.mode & 0o077)))) throw new Error();
  return s;
};
const writeNew = (p, data) => fs.writeFileSync(p, data, { flag: "wx", mode: 0o600 });
const commit = (dir, name, obj) => {
  const tmp = file(dir, name + "." + process.pid);
  writeNew(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file(dir, name));
};
const bounded = (dir, name, cap) => {
  const p = file(dir, name);
  if (!stat(p)) return null;
  const fd = fs.openSync(p, O.O_RDONLY | O.O_NOFOLLOW | O.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1) throw new Error();
    const data = Buffer.alloc(Math.min(s.size, cap));
    let offset = 0;
    while (offset < data.length) {
      const n = fs.readSync(fd, data, offset, data.length - offset, null);
      if (!n) break;
      offset += n;
    }
    if (offset !== data.length) throw new Error();
    return { data, clipped: data.length < s.size };
  } finally { fs.closeSync(fd); }
};
const readJson = (dir, name) => {
  const got = bounded(dir, name, ${META_MAX});
  if (!got) return null;
  if (got.clipped) throw new Error();
  const value = JSON.parse(got.data.toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
  return value;
};
const pidStamp = (pid) => {
  try { process.kill(pid, 0); } catch (e) {
    if (e.code === "ESRCH") return null;
    throw e;
  }
  if (process.platform !== "linux") return "alive";
  const raw = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
  const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
  if (!/^\d+$/.test(fields[19] ?? "")) throw new Error();
  if (fields[0] === "Z" || fields[0] === "X") return null;
  const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  if (!boot) throw new Error();
  return boot + ":" + fields[19];
};
const ownsMeta = (meta, digest) => typeof meta?.nonce === "string" && /^[0-9a-f]{64}$/.test(meta.nonce)
  && meta.nonce.startsWith(digest.slice(13, 45)) && Number.isFinite(meta.created)
  && (meta.harness === "claude" || meta.harness === "codex");
const unchanged = (p, initial) => {
  const current = stat(p);
  return current?.dev === initial.dev && current.ino === initial.ino
    && current.mtimeMs === initial.mtimeMs && current.ctimeMs === initial.ctimeMs;
};

function beforeMeta(dir, slot, i) {
  const now = Date.now();
  if (now - slot.mtimeMs < ${STAGING_MS}) return { state: "unknown" };
  const names = fs.readdirSync(dir);
  let draft = null;
  if (names.length) {
    // commit이 남긴 메타 사본 하나만 허용한다. 입력·자격·워커 등 다른 흔적이 있으면 건드리지 않는다.
    const match = names.length === 1 && /^meta\.json\.([1-9]\d{0,9})$/.exec(names[0]);
    if (!match) return { state: "unknown" };
    const pid = Number(match[1]);
    const draftPath = file(dir, names[0]);
    const s = stat(draftPath);
    if (pid > 2147483647 || !s?.isFile() || s.uid !== process.getuid() || s.nlink !== 1
        || (s.mode & 0o177) || s.size > ${META_MAX} || now - s.mtimeMs < ${STAGING_MS} || pidStamp(pid) !== null) {
      return { state: "unknown" };
    }
    const contents = bounded(dir, names[0], ${META_MAX});
    if (!contents || contents.clipped) return { state: "unknown" };
    // 쓰기를 끝낸 사본은 실행 식별자도 대조한다. 중간에 끊긴 사본은 위의 파일·작성자 검사로 확인한다.
    let stagedMeta;
    try { stagedMeta = JSON.parse(contents.data.toString("utf8")); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    if (stagedMeta !== undefined && (!ownsMeta(stagedMeta, i.digest) || now - stagedMeta.created < ${STAGING_MS})) {
      return { state: "unknown" };
    }
    if (!unchanged(draftPath, s)) return { state: "unknown" };
    draft = draftPath;
  }
  if (!unchanged(dir, slot)) return { state: "unknown" };
  if (i.op !== "reap") return { state: "lost" };
  if (draft) fs.unlinkSync(draft);
  fs.rmdirSync(dir);   // 새 파일이 생겼으면 지우지 않는다.
  return { state: "missing" };
}

function supervise(dir, nonce, runtimeSec) {
  const cwd = file(dir, "work");
  const credentials = file(dir, "credentials");
  const meta = readJson(dir, "meta.json");
  if (meta?.nonce !== nonce) return;
  const finish = (code, result, clipped) => {
    fs.rmSync(credentials, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
    commit(dir, "exit.json", { nonce, code, clipped, result });
  };
  const stopRequested = () => {
    try { return readJson(dir, "stop.json")?.nonce === nonce; }
    catch { return false; } // 같은 시각에 취소 파일을 쓰고 있으면 다음 조회에서 다시 본다.
  };
  commit(dir, "worker.json", { nonce, pid: process.pid, stamp: pidStamp(process.pid) });
  const fd = fs.openSync(file(dir, "stream.jsonl"), "wx", 0o600);
  const canceled = stopRequested();
  // worker가 없는 채 준비 유예를 넘긴 일감은 조회 쪽에서 유실로 확정할 수 있다.
  if (canceled || Date.now() - meta.created >= ${STAGING_MS}) {
    fs.closeSync(fd);
    return finish(null, canceled ? "canceled" : "timeout", true);
  }
  const child = spawn(process.execPath, [file(dir, "run.mjs")], {
    cwd, env: { ...process.env, HOME: cwd, TMPDIR: cwd, CREDENTIALS_DIRECTORY: credentials },
    stdio: ["ignore", "pipe", "ignore"],
  });
  let bytes = 0, clipped = false, forced, killTimer;
  const interrupt = (reason) => {
    if (forced) return;
    forced = reason;
    child.kill("SIGTERM");
    killTimer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  };
  child.stdout.on("data", (b) => {
    const part = b.subarray(0, Math.max(0, ${OUTPUT_MAX} - bytes));
    try {
      let offset = 0;
      while (offset < part.length) offset += fs.writeSync(fd, part, offset, part.length - offset);
      bytes += part.length;
      clipped ||= part.length !== b.length;
    } catch { clipped = true; interrupt("failure"); }
  });
  child.on("error", () => {});
  const timeout = setTimeout(() => interrupt("timeout"), runtimeSec * 1000);
  const poll = setInterval(() => {
    if (stopRequested()) interrupt("canceled");
  }, 250);
  child.on("close", (code) => {
    clearInterval(poll);
    clearTimeout(timeout);
    clearTimeout(killTimer);
    fs.closeSync(fd);
    finish(code, forced ?? (code === 0 ? "success" : "failure"), clipped);
  });
}
async function command(i) {
  const home = i.home;
  if (process.env.HOME !== home || fs.realpathSync(home) !== home || !folder(home, false, false)) throw new Error();
  if (i.op === "check-home") return { available: true };
  if (!/^[0-9a-f]{64}$/.test(i.digest)) throw new Error();
  const make = i.op === "start";
  const lively = file(home, ".lively"), root = file(lively, "direct-collect"), dir = file(root, i.digest);
  if (!folder(lively, make, false) || !folder(root, make, true)) return { state: "missing" };
  let created = false;
  const createdAt = Date.now();
  if (make) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); created = true; } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  if (created) {
    try {
      // mkdir를 한 프로세스만 입력과 nonce를 쓴다. 다른 시작 요청은 아래에서 기존 실행을 본다.
      // 메타 쓰기 전에 멈췄던 프로세스가 늦게 살아나도 원래 준비 시각을 기준으로 감독기가 시작을 차단한다.
      commit(dir, "meta.json", { nonce: i.nonce, harness: i.harness, created: createdAt });
      const credentials = file(dir, "credentials");
      fs.mkdirSync(credentials, { mode: 0o700 });
      fs.mkdirSync(file(dir, "work"), { mode: 0o700 });
      writeNew(file(dir, "run.mjs"), Buffer.from(i.runner, "base64"));
      writeNew(file(dir, "job.json"), i.job);
      writeNew(file(credentials, "login"), i.login);
      writeNew(file(dir, "seat.cjs"), i.script);
      const child = spawn(process.execPath, [file(dir, "seat.cjs"), dir, i.nonce, String(i.runtimeSec)], {
        cwd: dir, detached: true, stdio: "ignore",
        env: { PATH: process.env.PATH, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL },
      });
      await new Promise((ok, no) => { child.once("spawn", ok); child.once("error", no); });
      child.unref();
      return { state: "running", harness: i.harness };
    } catch {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error();
    }
  }
  const slot = folder(dir, false, true);
  if (!slot) return { state: "missing" };
  const meta = readJson(dir, "meta.json");
  if (!meta) return beforeMeta(dir, slot, i);
  if (!ownsMeta(meta, i.digest)) return { state: "unknown" };
  let end = readJson(dir, "exit.json");
  let live = false, starting = false;
  if (!end) {
    const expired = Date.now() - meta.created >= ${STAGING_MS};
    const worker = readJson(dir, "worker.json");
    if (worker && (worker.nonce !== meta.nonce || !Number.isSafeInteger(worker.pid) || worker.pid <= 1
      || typeof worker.stamp !== "string" || !worker.stamp)) return { state: "unknown" };
    live = !!worker && pidStamp(worker.pid) === worker.stamp;
    starting = !worker && !expired;
    // 감독 프로세스가 조회 중에 끝났다면 먼저 못 본 종료 파일이 지금은 있을 수 있다.
    if (!live && !starting) end = readJson(dir, "exit.json");
  }
  if (end && (end.nonce !== meta.nonce || typeof end.clipped !== "boolean"
      || (end.code !== null && (!Number.isInteger(end.code) || end.code < 0 || end.code > 255))
      || !["success", "failure", "canceled", "timeout"].includes(end.result))) return { state: "unknown" };
  if (i.op === "reap") {
    if (!end && (live || starting)) {
      if (i.stop) {
        try { writeNew(file(dir, "stop.json"), JSON.stringify({ nonce: meta.nonce })); }
        catch (e) { if (e.code !== "EEXIST") throw e; }
      }
      return { state: "running" };
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return { state: "missing" };
  }
  if (end) {
    if (i.op !== "read") return { state: "done", harness: meta.harness };
    const out = bounded(dir, "stream.jsonl", ${OUTPUT_MAX});
    // 종전 감독기는 러너를 열기 전에 취소되면 worker와 stream 없이 종료 파일만 남겼다.
    if (!out && !(end.result === "canceled" && end.code === null && end.clipped && !stat(file(dir, "worker.json")))) {
      return { state: "unknown" };
    }
    return { state: "done", harness: meta.harness, exit: end.code, result: end.result,
      stream: out?.data.toString("base64") ?? "", clipped: end.clipped || out?.clipped === true };
  }
  return { state: live ? "running" : starting ? "starting" : "lost", harness: meta.harness };
}
if (process.argv.length > 4) {
  supervise(process.argv[2], process.argv[3], Number(process.argv[4]));
} else {
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { text += chunk; });
  process.stdin.on("end", () => { command(JSON.parse(text)).then(json, () => json({ state: "error" })); });
}
`;

type LocalResult = { state: "missing" | "unknown" | "starting" | "running" | "done" | "lost" | "error"; harness?: Harness;
  stream?: string; clipped?: boolean; exit?: unknown; result?: unknown };

class LaunchGuardError extends Error {
  constructor(cause: unknown) { super("직접 수집 시작 잠금 실패", { cause }); }
}

async function launchWithGuard<T>(guard: LaunchGuard | undefined, launch: () => Promise<T>): Promise<T> {
  if (!guard) return launch();
  try { return await guard(launch); }
  catch (error) { throw new LaunchGuardError(error); }
}

export function makeDirectCollectSeat(d: SeatDeps = defaults, { allowManagedStart = false as boolean | (() => boolean) } = {}) {
  const managedStart = (): boolean => typeof allowManagedStart === "function" ? allowManagedStart() : allowManagedStart;
  const starting = new Map<string, Promise<void>>();
  function location(user: LivelyUser, runId: string, mode: Mode) {
    const { slug, id } = d.workspace();
    if (mode === "unavailable" || (mode === "managed" && !slug) || !user.userId || !runId.trim()) return null;
    const digest = createHash("sha256").update(JSON.stringify([id, slug, user.userId, runId])).digest("hex");
    return { digest, mode, managed: mode === "managed" ? managedCoords(slug!, digest, d.root()) : null };
  }
  function recoveryLocation(user: LivelyUser, runId: string) {
    if (managedStart()) return location(user, runId, d.mode());
    // 매니지드 배포가 아니면 로컬에서만 실행한다. 나중에 생긴 op 소켓이 기존 실행의 좌표를 바꾸지 않는다.
    return configuredMode(false) === "local" ? location(user, runId, "local") : null;
  }

  async function start(
    user: LivelyUser, at: NonNullable<ReturnType<typeof location>>, input: DirectJob, guardLaunch?: LaunchGuard,
  ): Promise<void> {
    let job: DirectJob;
    try { job = readDirectJob(JSON.stringify(input)); } catch { throw new HttpError(400, "직접 수집 일감의 형식을 확인하지 못했습니다"); }
    const provider = planProviderOf(job.plan)!;
    const harness: Harness = provider === "claude" ? "claude" : "codex";
    const c = at.managed;
    const nonce = freshNonce(at.digest);
    let owner: Awaited<ReturnType<SeatDeps["ownerHome"]>> = null;
    const localCheck = () => d.member<LocalResult>(owner!.osUser, LOCAL_JS, { op: "status", home: owner!.home, digest: at.digest }, { timeoutMs: 10_000 });
    const knownLocalStart = (r: LocalResult | null): boolean =>
      r?.harness === harness && ["running", "done", "lost"].includes(r.state);
    if (c) {
      const same = await managedObserve(c, d);
      if ((same.state === "live" || same.state === "ended") && same.meta.harness === harness) return;
      if (same.state === "staging" || same.state === "unknown") throw new HttpError(503, "직접 수집 실행 자리의 기존 상태를 확인하지 못했습니다");
      if (same.state !== "empty") throw new HttpError(409, "직접 수집 실행 자리가 다른 실행에 쓰이고 있습니다");
      if (!d.sandboxAvailable()) throw new HttpError(503, "관리형 직접 수집 실행 자리를 사용할 수 없습니다");
      const hello = await d.op({ op: "hello" }, {}, { timeoutMs: 5000 });
      if (!hello.ok || !Array.isArray(hello.profiles) || !hello.profiles.includes(PROFILE)) {
        throw new HttpError(503, "중앙 실행기가 직접 수집 프로필을 지원하지 않습니다");
      }
      job.timeoutSec = jobTimeout(at.mode, job.timeoutSec);
    } else {
      owner = await d.ownerHome(user);
      if (!owner) throw new HttpError(409, "중앙 호스트에 구성원 전용 실행 홈이 없습니다");
      const prior = await localCheck();
      if (prior.state !== "missing") {
        if (knownLocalStart(prior)) return;
        throw new HttpError(503, "구성원 실행 홈의 기존 상태를 확인하지 못했습니다");
      }
    }
    const runtimeSec = job.timeoutSec + EXIT_GRACE_SEC;
    const config = Buffer.from(JSON.stringify(job));
    const runner = await d.runner().catch(() => { throw new HttpError(503, "직접 수집 러너 파일을 읽지 못했습니다"); });
    if (!runner.length || runner.length + config.length > MAX_JOB_BYTES) throw new HttpError(503, "직접 수집 일감이 실행기 입력 상한을 벗어났습니다");
    owner ??= await d.ownerHome(user);
    if (!owner) throw new HttpError(409, "구성원 전용 로그인 홈이 없습니다");
    const login = await d.login(user, { ...owner, managed: !!c }, provider, (runtimeSec + EXIT_GRACE_SEC) * 1000);
    try {
      if (c) {
        const r = await launchWithGuard(guardLaunch, () => d.op({
          op: "launch", slug: c.slug, task_id: c.taskId, attempt: ATTEMPT, profile: PROFILE, harness, nonce,
          env: { LIVELY_HARNESS: harness, LVLY_TENANT_SLUG: c.slug }, limits: { runtime_sec: runtimeSec },
        }, { files: [{ name: "run.mjs", data: runner }, { name: "job.json", data: config }],
          creds: [{ name: "login", data: login }] }, { timeoutMs: LAUNCH_WAIT_MS })
          .catch((error: unknown) => ({
            ok: false, code: "op_unreachable", unit: undefined, task_dir: undefined, error: (error as NodeJS.ErrnoException | null)?.code,
          })));
        if (r.ok && r.unit === c.unit && r.task_dir === c.dir) return;
        if (r.code === "busy") throw new HttpError(429, "중앙 직접 수집 실행 자리가 가득 찼습니다");
        if (r.code === "op_unreachable" && launchUndelivered(r.error)) {
          throw new HttpError(503, "중앙 실행기에 직접 수집 시작 요청을 보내지 못했습니다");
        }
        if (r.ok || r.code === "exists" || r.code === "internal" || (typeof r.code === "string" && r.code.startsWith("op_"))) {
          const same = await managedObserve(c, d).catch(() => ({ state: "unknown" } as const));
          if ((same.state === "live" || same.state === "ended") && same.meta.harness === harness
              && (r.code === "exists" || same.meta.nonce === nonce)) return;
          throw new DirectCollectStartUnconfirmedError();
        }
        throw new HttpError(503, "중앙 실행기가 직접 수집 실행을 시작하지 못했습니다");
      }
      const { osUser, home } = owner;
      const request = {
        op: "start", home, digest: at.digest, nonce, harness, runtimeSec,
        runner: runner.toString("base64"), job: config.toString("utf8"), login: login.toString("utf8"), script: LOCAL_JS,
      };
      const launch = async () => {
        try { return await d.member<LocalResult>(osUser, LOCAL_JS, request, { timeoutMs: 10_000 }); }
        catch (error) {
          if (launchUndelivered((error as NodeJS.ErrnoException | null)?.code)) {
            throw new HttpError(503, "구성원 실행 홈에 직접 수집 시작 요청을 보내지 못했습니다");
          }
          return null;
        }
      };
      const r = await launchWithGuard(guardLaunch, launch);
      if (knownLocalStart(r)) return;
      if (r?.state === "error") throw new HttpError(503, "구성원 실행 홈에서 직접 수집을 시작하지 못했습니다");
      if (knownLocalStart(await localCheck().catch(() => null))) return;
      throw new DirectCollectStartUnconfirmedError();
    } finally { login.fill(0); }
  }

  return {
    async start(user: LivelyUser, runId: string, job: DirectJob, guardLaunch?: LaunchGuard): Promise<void> {
      const at = location(user, runId, d.mode());
      if (!at) throw new HttpError(503, "직접 수집을 실행할 중앙 자리를 확인하지 못했습니다");
      // 관리형 실행은 실제 매니지드 배포(managedDirectCollection)와 가짜 실행기 시험에서만 연다.
      if (at.mode !== "local" && !managedStart()) throw new HttpError(403, "직접 수집에 사용할 수 있는 실행 자리가 필요합니다");
      const pending = starting.get(at.digest);
      if (pending) return pending;
      const p = start(user, at, job, guardLaunch).catch((error: unknown) => {
        if (error instanceof LaunchGuardError) throw error.cause;
        if (error instanceof HttpError) throw error;
        throw new HttpError(503, "직접 수집 실행 자리를 준비하지 못했습니다");
      }).finally(() => starting.delete(at.digest));
      starting.set(at.digest, p);
      return p;
    },
    async read(user: LivelyUser, runId: string): Promise<DirectCollectSeatState> {
      try {
        const at = recoveryLocation(user, runId);
        if (!at || starting.has(at.digest)) return { state: "unknown" };
        if (at.managed) return await readManaged(at.managed, d);
        const owner = await d.ownerHome(user);
        if (!owner) return { state: "unknown" };
        const r = await d.member<LocalResult>(owner.osUser, LOCAL_JS, { op: "read", home: owner.home, digest: at.digest }, { timeoutMs: 10_000 });
        if (r.state === "missing") return { state: "missing" };
        if (r.state === "running") return { state: "running" };
        if (r.state === "lost") return lost();
        if (r.state !== "done" || typeof r.stream !== "string" || typeof r.clipped !== "boolean") return { state: "unknown" };
        const exit = readExitCode(r.exit);
        return completed(Buffer.from(r.stream, "base64"), r.clipped, exit, r.result);
      } catch { return { state: "unknown" }; }
    },
    async reap(user: LivelyUser, runId: string, stop = false): Promise<boolean> {
      try {
        const at = recoveryLocation(user, runId);
        if (!at || starting.has(at.digest)) return false;
        const c = at.managed;
        if (c) {
          const st = await managedObserve(c, d);
          if (st.state === "empty") return true;
          if (st.state !== "ended" && !(stop && st.state === "live")) return false;
          const same = async () => {
            const m = await readManagedMeta(c, d);
            return m.state === "owned" && m.meta.nonce === st.meta.nonce;
          };
          if (!await same()) return false;
          if (st.state === "live") {
            const stopped = await d.op({ op: "stop", unit: c.unit });
            if (!stopped.ok || stopped.unit !== c.unit || !await same()) return false;
          }
          const r = await d.op({ op: "reap", unit: c.unit, keep_dir: false });
          return r.ok && r.unit === c.unit && r.removed_dir === true;
        }
        const owner = await d.ownerHome(user);
        if (!owner) return false;
        const r = await d.member<LocalResult>(owner.osUser, LOCAL_JS, { op: "reap", home: owner.home, digest: at.digest, stop }, { timeoutMs: 10_000 });
        return r.state === "missing";
      } catch { return false; }
    },
  };
}

const seat = makeDirectCollectSeat(defaults, { allowManagedStart: managedDirectCollection });
/**
 * 직접 수집을 새로 시작할 자리가 있는가 — 셀프호스트는 구성원 OS 계정 홈, 매니지드는 CP 수집 샌드박스(#6533 — 종전엔 로컬에서만 열었다).
 *  실행기 소켓만 있는 셀프호스트 박스는 매니지드로 보지 않는다(managedDirectCollection).
 */
export const directCollectionAvailable = (): boolean => {
  const mode = defaults.mode();
  return mode === "local" || (mode === "managed" && managedDirectCollection());
};
export const directCollectionRecoveryAvailable = (): boolean => configuredMode(false) === "local" || managedDirectCollection();
export async function directCollectOwnerAvailable(
  user: LivelyUser, d: Pick<SeatDeps, "mode" | "ownerHome" | "member"> = defaults, managed: () => boolean = managedDirectCollection,
): Promise<boolean> {
  try {
    if (!user.userId) return false;
    //  매니지드 — 그 사람 홈은 게이트웨이 호스트가 아니라 멤버 중계 너머에 있다. 홈 자리만 확인하고, 로그인은 빌릴 때 확인한다
    //   (borrowDirectCollectLogin — 없거나 만료면 409 로 사람에게 다시 로그인을 부탁한다).
    if (d.mode() === "managed") return managed() && !!(await d.ownerHome(user));
    if (d.mode() !== "local") return false;
    const owner = await d.ownerHome(user);
    if (!owner) return false;
    const check = await d.member<{ available?: boolean }>(
      owner.osUser, LOCAL_JS, { op: "check-home", home: owner.home }, { timeoutMs: 5000 },
    );
    return check?.available === true;
  } catch { return false; }
}
export const directCollectSeatTimeout = (sec: number): number => jobTimeout(defaults.mode(), sec);
export const startDirectCollectSeat = seat.start;
export const readDirectCollectSeat = seat.read;
export const reapDirectCollectSeat = seat.reap;
