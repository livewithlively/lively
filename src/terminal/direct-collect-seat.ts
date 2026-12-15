// 직접 수집의 실행과 회수. 호출자는 DB 실행 행에서 워크스페이스·구성원 소유권을 확인하고 결과를 저장한 뒤 회수한다.
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { execTopology } from "../exec-topology.js";
import { HttpError } from "../http-error.js";
import { callTaskOp, lastEndLine, sandboxAvailable, sandboxDataRoot, sandboxOpSock } from "../node/sandbox-task.js";
import { localTaskFs, type TaskRead } from "../node/tasks.js";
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
  | { state: "missing" | "running" }
  | { state: "done"; output: DirectOutput; exit: number | null; reason?: string };

/** op 응답이 유실됐고 실행 성립 여부도 아직 확인되지 않았다. 호출자가 DB 행을 유지하면 조회로 이어받을 수 있다. */
export class DirectCollectStartUnconfirmedError extends HttpError {
  constructor() { super(503, "직접 수집이 시작됐는지 아직 확인하지 못했습니다"); }
}

type Harness = "claude" | "codex";
type Mode = "managed" | "local" | "unavailable";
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

const defaults: SeatDeps = {
  mode() {
    const t = execTopology();
    if (t.sessionHost === "node") return "unavailable";
    if (t.hooks.sessionEnsure || process.env.LIVELY_CODE_ROOT || existsSync(sandboxOpSock())) return "managed";
    return t.storage === "colocated" && t.sessionHost === "local" ? "local" : "unavailable";
  },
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
const ownNonce = (digest: string, nonce: unknown): nonce is string =>
  typeof nonce === "string" && /^[0-9a-f]{64}$/.test(nonce) && nonce.startsWith(noncePrefix(digest));
const outFile = (c: Coordinates, name: string): string => path.join(c.dir, "out", name);
const metaRead = (c: Coordinates) => ({ key: "meta", path: outFile(c, "meta.json"), max: META_MAX });
const readExitCode = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255 ? value : null;

function readManagedMeta(c: Coordinates, read: TaskRead | null | undefined): Meta | null {
  const m = parseMeta(read);
  if (m?.v !== 1 || m.unit !== c.unit || m.slug !== c.slug || m.task_id !== c.taskId || m.attempt !== ATTEMPT
      || m.profile !== PROFILE || m.mark !== MARK || (m.harness !== "claude" && m.harness !== "codex")
      || !ownNonce(c.digest, m.nonce) || typeof m.created_at !== "string") return null;
  const created = Date.parse(m.created_at);
  return Number.isFinite(created) ? { nonce: m.nonce, harness: m.harness, created } : null;
}

type End = NonNullable<ReturnType<typeof lastEndLine>>;
type Observation =
  | { state: "empty" | "unknown" | "foreign" }
  | { state: "staging" | "live"; meta: Meta }
  | { state: "ended"; meta: Meta; end: End | null };

function endOf(tail: TaskRead | null | undefined, meta: Meta): End | null {
  if (!tail) return null;
  // 꼬리의 첫 줄은 중간부터 읽었을 수 있고, 마지막 개행 전까지만 완성된 줄이다.
  let b = tail.buf;
  if (tail.size > b.length) b = b.subarray(b.indexOf(10) + 1);
  return lastEndLine(b.subarray(0, Math.max(0, b.lastIndexOf(10) + 1)).toString("utf8"), meta.nonce);
}

async function managedObserve(c: Coordinates, d: SeatDeps): Promise<Observation> {
  const readMeta = () => d.readMany([metaRead(c)]);
  const readEnd = async (meta: Meta) => endOf((await d.readMany([
    { key: "tail", path: outFile(c, "stream.jsonl"), max: 8192, tail: true },
  ])).tail, meta);
  const first = await readMeta();
  const m = readManagedMeta(c, first.meta);
  if (first.meta && !m) return { state: "foreign" };
  const end = m && await readEnd(m);
  if (end) return { state: "ended", meta: m, end };
  const st = await d.op({ op: "status", unit: c.unit }, {}, { timeoutMs: 5000 });
  if (!st.ok || st.unit !== c.unit) return m ? { state: "staging", meta: m } : { state: "unknown" };
  // status가 끝을 봤다면 종료 줄을 다시 읽는다. 앞의 파일 조회와 상태 조회 사이에 붙었을 수 있다.
  const live = st.load === "loaded" && ["active", "activating", "deactivating", "reloading"].includes(String(st.active));
  if (live && m) return { state: "live", meta: m };
  const last = await readMeta();
  const meta = readManagedMeta(c, last.meta);
  if (last.meta && (!meta || (m && m.nonce !== meta.nonce))) return { state: "foreign" };
  if (!meta) return st.load === "not-found" && !m ? { state: "empty" } : { state: "unknown" };
  const lastEnd = await readEnd(meta);
  if (lastEnd || st.active === "failed"
      || ((st.load === "not-found" || st.active === "inactive") && d.now() - meta.created >= STAGING_MS)) {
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
  if (st.state !== "ended") return { state: st.state === "empty" || st.state === "foreign" ? "missing" : "running" };
  if (!st.end) return lost();
  const got = await d.readMany([
    { key: "stream", path: outFile(c, "stream.jsonl"), max: OUTPUT_MAX },
    metaRead(c),
  ]);
  if (readManagedMeta(c, got.meta)?.nonce !== st.meta.nonce) return { state: "missing" };
  const exit = st.end.exit_code === "exited" && /^(0|[1-9]\d{0,2})$/.test(st.end.exit_status) ? readExitCode(Number(st.end.exit_status)) : null;
  const stream = got.stream;
  return completed(stream?.buf ?? Buffer.alloc(0), !stream || stream.size !== stream.buf.length, exit, st.end.result);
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
  return !!s;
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
    return { data: data.subarray(0, offset), clipped: offset !== s.size };
  } finally { fs.closeSync(fd); }
};
const readJson = (dir, name) => {
  const got = bounded(dir, name, ${META_MAX});
  if (!got || got.clipped) return null;
  try { return JSON.parse(got.data.toString("utf8")); } catch { return null; }
};
const pidStamp = (pid) => {
  try {
    process.kill(pid, 0);   // 살아 있는지만 확인한다. 이 pid에 종료 신호를 보내지 않는다.
    if (process.platform !== "linux") return "alive";
    const raw = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
    return fields[0] === "Z" ? null : fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() + ":" + fields[19];
  } catch { return null; }
};
function supervise(dir, nonce, runtimeSec) {
  const cwd = file(dir, "work");
  const credentials = file(dir, "credentials");
  if (readJson(dir, "meta.json")?.nonce !== nonce) return;
  const finish = (code, result, clipped) => {
    fs.rmSync(credentials, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
    commit(dir, "exit.json", { nonce, code, clipped, result });
  };
  if (readJson(dir, "stop.json")?.nonce === nonce) return finish(null, "canceled", true);
  commit(dir, "worker.json", { nonce, pid: process.pid, stamp: pidStamp(process.pid) });
  const fd = fs.openSync(file(dir, "stream.jsonl"), "wx", 0o600);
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
    try { if (readJson(dir, "stop.json")?.nonce === nonce) interrupt("canceled"); } catch {}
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
  if (!/^[0-9a-f]{64}$/.test(i.digest)) throw new Error();
  const make = i.op === "start";
  const lively = file(home, ".lively"), root = file(lively, "direct-collect"), dir = file(root, i.digest);
  if (!folder(lively, make, false) || !folder(root, make, true)) return { state: "missing" };
  let created = false;
  if (make) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); created = true; } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  if (created) {
    try {
      // mkdir를 한 프로세스만 입력과 nonce를 쓴다. 다른 시작 요청은 아래에서 기존 실행을 본다.
      commit(dir, "meta.json", { nonce: i.nonce, harness: i.harness, created: Date.now() });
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
  if (!folder(dir, false, true)) return { state: "missing" };
  const meta = readJson(dir, "meta.json");
  if (!meta && i.op === "reap" && Date.now() - stat(dir)?.mtimeMs >= ${STAGING_MS} && fs.readdirSync(dir).length === 0) {
    // 시작 프로세스가 디렉터리만 만들고 꺼진 경우다. 자격을 쓰기 전에 meta를 먼저 확정한다.
    fs.rmdirSync(dir);
    return { state: "missing" };
  }
  if (!meta || !/^[0-9a-f]{64}$/.test(meta.nonce) || !meta.nonce.startsWith(i.digest.slice(13, 45))) return { state: "unknown" };
  const end = readJson(dir, "exit.json");
  const worker = readJson(dir, "worker.json");
  if (worker && worker.nonce !== meta.nonce) return { state: "unknown" };
  const live = worker?.nonce === meta.nonce && Number.isSafeInteger(worker.pid) && worker.pid > 1
    && typeof worker.stamp === "string" && pidStamp(worker.pid) === worker.stamp;
  const done = end?.nonce === meta.nonce;
  const starting = !worker && Date.now() - meta.created < ${STAGING_MS};
  if (i.op === "reap") {
    if (!done && (live || starting)) {
      if (i.stop) {
        try { writeNew(file(dir, "stop.json"), JSON.stringify({ nonce: meta.nonce })); }
        catch (e) { if (e.code !== "EEXIST") throw e; }
      }
      return { state: "running" };
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return { state: "missing" };
  }
  if (done) {
    const out = i.op === "read" ? bounded(dir, "stream.jsonl", ${OUTPUT_MAX}) : null;
    return { state: "done", harness: meta.harness, exit: end.code, result: end.result,
      stream: out?.data.toString("base64"), clipped: end.clipped || !out || out.clipped };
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

export function makeDirectCollectSeat(d: SeatDeps = defaults) {
  const starting = new Map<string, Promise<void>>();
  function location(user: LivelyUser, runId: string) {
    const mode = d.mode();
    const { slug, id } = d.workspace();
    if (mode === "unavailable" || (mode === "managed" && !slug) || !user.userId || !runId.trim()) return null;
    const digest = createHash("sha256").update(JSON.stringify([id, slug, user.userId, runId])).digest("hex");
    return { digest, mode, managed: mode === "managed" ? managedCoords(slug!, digest, d.root()) : null };
  }

  async function start(user: LivelyUser, at: NonNullable<ReturnType<typeof location>>, input: DirectJob): Promise<void> {
    let job: DirectJob;
    try { job = readDirectJob(JSON.stringify(input)); } catch { throw new HttpError(400, "직접 수집 일감의 형식을 확인하지 못했습니다"); }
    const provider = planProviderOf(job.plan)!;
    const harness: Harness = provider === "claude" ? "claude" : "codex";
    const c = at.managed;
    const nonce = freshNonce(at.digest);
    let owner: Awaited<ReturnType<SeatDeps["ownerHome"]>> = null;
    const localCheck = (op: string) => d.member<LocalResult>(owner!.osUser, LOCAL_JS, { op, home: owner!.home, digest: at.digest }, { timeoutMs: 10_000 });
    if (c) {
      const same = await managedObserve(c, d);
      if ((same.state === "live" || same.state === "ended") && same.meta.harness === harness) return;
      if (same.state === "staging" || same.state === "unknown") throw new DirectCollectStartUnconfirmedError();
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
      const prior = await localCheck("status");
      if (prior.state !== "missing") {
        if (["running", "done", "lost"].includes(prior.state) && prior.harness === harness) return;
        throw new DirectCollectStartUnconfirmedError();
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
        const r = await d.op({
          op: "launch", slug: c.slug, task_id: c.taskId, attempt: ATTEMPT, profile: PROFILE, harness, nonce,
          env: { LIVELY_HARNESS: harness, LVLY_TENANT_SLUG: c.slug }, limits: { runtime_sec: runtimeSec },
        }, { files: [{ name: "run.mjs", data: runner }, { name: "job.json", data: config }],
          creds: [{ name: "login", data: login }] }, { timeoutMs: LAUNCH_WAIT_MS })
          .catch(() => ({ ok: false, code: "op_unreachable", unit: undefined, task_dir: undefined }));
        if (r.ok && r.unit === c.unit && r.task_dir === c.dir) return;
        if (r.code === "busy") throw new HttpError(429, "중앙 직접 수집 실행 자리가 가득 찼습니다");
        if (r.ok || r.code === "exists" || r.code === "internal" || (typeof r.code === "string" && r.code.startsWith("op_"))) {
          const same = await managedObserve(c, d);
          if ((same.state === "live" || same.state === "ended") && same.meta.harness === harness
              && (r.code === "exists" || same.meta.nonce === nonce)) return;
          throw new DirectCollectStartUnconfirmedError();
        }
        throw new HttpError(503, "중앙 실행기가 직접 수집 실행을 시작하지 못했습니다");
      }
      const r = await d.member<LocalResult>(owner.osUser, LOCAL_JS, {
        op: "start", home: owner.home, digest: at.digest, nonce, harness, runtimeSec,
        runner: runner.toString("base64"), job: config.toString("utf8"), login: login.toString("utf8"), script: LOCAL_JS,
      }, { timeoutMs: 10_000 }).catch(() => localCheck("status").catch(() => null));
      if (r && ["running", "done", "lost"].includes(r.state) && r.harness === harness) return;
      if (r?.state === "error") throw new HttpError(503, "구성원 실행 홈에서 직접 수집을 시작하지 못했습니다");
      throw new DirectCollectStartUnconfirmedError();
    } finally { login.fill(0); }
  }

  return {
    async start(user: LivelyUser, runId: string, job: DirectJob): Promise<void> {
      const at = location(user, runId);
      if (!at) throw new HttpError(503, "직접 수집을 실행할 중앙 자리를 확인하지 못했습니다");
      const pending = starting.get(at.digest);
      if (pending) return pending;
      const p = start(user, at, job).catch((error: unknown) => {
        if (error instanceof HttpError) throw error;
        throw new HttpError(503, "직접 수집 실행 자리를 준비하지 못했습니다");
      }).finally(() => starting.delete(at.digest));
      starting.set(at.digest, p);
      return p;
    },
    async read(user: LivelyUser, runId: string): Promise<DirectCollectSeatState> {
      const at = location(user, runId);
      if (!at) return { state: "missing" };
      if (starting.has(at.digest)) return { state: "running" };
      if (at.managed) return readManaged(at.managed, d).catch(() => ({ state: "running" }));
      try {
        const owner = await d.ownerHome(user);
        if (!owner) return { state: "missing" };
        const r = await d.member<LocalResult>(owner.osUser, LOCAL_JS, { op: "read", home: owner.home, digest: at.digest }, { timeoutMs: 10_000 });
        if (r.state === "missing") return { state: "missing" };
        if (r.state === "lost") return lost();
        if (r.state !== "done") return { state: "running" };
        const exit = readExitCode(r.exit);
        return completed(Buffer.from(r.stream ?? "", "base64"), r.clipped !== false, exit, r.result);
      } catch { return { state: "running" }; }
    },
    async reap(user: LivelyUser, runId: string, stop = false): Promise<boolean> {
      const at = location(user, runId);
      if (!at || starting.has(at.digest)) return false;
      try {
        const c = at.managed;
        if (c) {
          const st = await managedObserve(c, d);
          if (st.state === "empty") return true;
          if (st.state !== "ended" && !(stop && st.state === "live")) return false;
          const same = async () => readManagedMeta(c, (await d.readMany([metaRead(c)])).meta)?.nonce === st.meta.nonce;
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

const seat = makeDirectCollectSeat();
export const directCollectSeatTimeout = (sec: number): number => jobTimeout(defaults.mode(), sec);
export const startDirectCollectSeat = seat.start;
export const readDirectCollectSeat = seat.read;
export const reapDirectCollectSeat = seat.reap;
