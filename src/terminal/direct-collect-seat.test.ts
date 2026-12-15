import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { LivelyUser } from "../context.js";
import { callTaskOp } from "../node/sandbox-task.js";
import { localTaskFs } from "../node/tasks.js";
import { captureLine, directJob, summaryLine } from "../org/collect/direct/job.js";
import type { CollectProvider } from "../org/collect/run-provider.js";
import { DIRECT_COLLECT_MANAGED_MAX_JOB_SEC, DirectCollectStartUnconfirmedError, makeDirectCollectSeat } from "./direct-collect-seat.js";

const alice: LivelyUser = { userId: "alice", email: "", scopes: [], projects: [] };
const bob: LivelyUser = { ...alice, userId: "bob" };
const runId = "cr-20261216000000-aaaaaa";
const raw = "synthetic-source-text";
const job = (provider: CollectProvider = "claude", timeoutSec = 600) =>
  directJob({ plan: { mode: "listing", app: provider === "chatgpt" ? "gmail" : "slack", provider },
    mailbox: provider === "chatgpt" ? "reader@example.test" : null, timeoutSec });
const summary = (provider: CollectProvider = "claude", captures = 1) =>
  summaryLine({ provider, done: true, code: null, apps: [], calls: 1, retried: 0, failed: 0, failures: {}, captures, ms: 1 });
const capture = captureLine({ saved_text: raw });

class FakeOp {
  readonly calls: Record<string, unknown>[] = [];
  readonly units = new Map<string, { dir: string; nonce: string; active: string }>();
  now = 2_000_000_000_000;
  launch: "ok" | "lost" | "unknown" | "busy" = "ok";
  hasProfile = true;
  credential: Buffer | undefined;
  checkedLaunch = false;
  onStatus?: () => Promise<void>;
  constructor(readonly root: string) {}

  readonly call: typeof callTaskOp = async (head, parts) => {
    this.calls.push(head);
    if (head.op === "hello") return { ok: true, profiles: this.hasProfile ? ["context", "login", "collect"] : ["context"] };
    if (head.op === "launch") {
      if (this.launch === "unknown") return { ok: false, code: "op_timeout", error: raw };
      if (this.launch === "busy") return { ok: false, code: "busy", error: raw };
      const unit = `lvly-task-${head.slug}-${head.task_id}-c1`;
      const dir = path.join(this.root, String(head.slug), `${head.task_id}-c1`);
      const nonce = String(head.nonce);
      this.checkedLaunch = head.v !== 2 && head.attempt === 1 && head.profile === "collect"
        && /^[a-f0-9]{64}$/.test(nonce) && Number.isSafeInteger(head.task_id)
        && JSON.stringify(head.env) === JSON.stringify({ LIVELY_HARNESS: head.harness, LVLY_TENANT_SLUG: head.slug })
        && parts?.files?.map((f) => f.name).join(",") === "run.mjs,job.json"
        && parts?.creds?.length === 1 && parts.creds[0].name === "login" && parts.creds[0].data.includes("synthetic-login");
      this.credential = parts?.creds?.[0]?.data;
      if (this.units.has(unit)) return { ok: false, code: "exists", unit };
      this.units.set(unit, { dir, nonce, active: "active" });
      const out = path.join(dir, "out");
      await fs.mkdir(out, { recursive: true });
      await fs.writeFile(path.join(out, "meta.json"), JSON.stringify({
        v: 1, unit, slug: head.slug, task_id: head.task_id, attempt: 1, profile: "collect", mark: "c",
        harness: head.harness, nonce, created_at: new Date(this.now).toISOString(),
      }));
      await fs.writeFile(path.join(out, "stream.jsonl"), "");
      await fs.writeFile(path.join(out, "stderr.log"), raw);
      return this.launch === "lost" ? { ok: false, code: "op_bad_reply", error: raw } : { ok: true, unit, task_dir: dir };
    }
    const unit = String(head.unit);
    const record = this.units.get(unit);
    if (head.op === "status") {
      await this.onStatus?.();
      return { ok: true, unit, load: record ? "loaded" : "not-found", active: record?.active ?? "inactive", result: raw };
    }
    if (head.op === "stop") {
      if (record) record.active = "deactivating";
      return { ok: true, unit };
    }
    if (head.op !== "reap" || !record || record.active === "active" || record.active === "deactivating") return { ok: false, code: "active", error: raw };
    this.units.delete(unit);
    await fs.rm(record.dir, { recursive: true, force: true });
    return { ok: true, unit, removed_dir: true };
  };

  seat(over: Partial<NonNullable<Parameters<typeof makeDirectCollectSeat>[0]>> = {}) {
    return makeDirectCollectSeat({
      mode: () => "managed", workspace: () => ({ slug: "example-tenant", id: "fixture-tenant" }),
      root: () => this.root, sandboxAvailable: () => true, now: () => this.now,
      op: this.call, readMany: (reqs) => localTaskFs.readMany(reqs), runner: async () => Buffer.from("// 가짜 실행기"),
      login: async () => Buffer.from("synthetic-login"),
      ownerHome: async () => ({ osUser: "box_alice", home: "/synthetic/box_alice" }),
      member: async () => { assert.fail("관리형 실행이 셀프호스트로 내려갔습니다"); },
      ...over,
    });
  }

  get only() {
    assert.equal(this.units.size, 1);
    return [...this.units.entries()][0]!;
  }
}

async function inScratch<T>(prefix: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), prefix));
  try { return await fn(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}
const withOp = (fn: (op: FakeOp) => Promise<void>) => inScratch("direct-seat-op-", (root) => fn(new FakeOp(root)));
const end = (nonce: string, result = "success", exit_status = "0") =>
  JSON.stringify({ type: "lvly_task_end", nonce, exit_code: "exited", exit_status, result }) + "\n";
const writeStream = (dir: string, text: string) => fs.writeFile(path.join(dir, "out", "stream.jsonl"), text);
const count = (op: FakeOp, name: string) => op.calls.filter((x) => x.op === name).length;

test("관리형 소켓 계약, 시작 응답 유실, 재시작 뒤 결과 조회와 회수", (t) => withOp(async (op) => {
  let sawProtocol = false;
  t.mock.method(net, "createConnection", () => {
    const stream = new EventEmitter();
    const chunks: Buffer[] = [];
    const finish = () => {
      void (async () => {
        const b = Buffer.concat(chunks);
        const newline = b.indexOf(10);
        const head = JSON.parse(b.subarray(0, newline).toString("utf8"));
        let offset = newline + 1;
        const body = (h: { name: string; size: number }) => {
          const p = { name: h.name, data: b.subarray(offset, offset + h.size) };
          offset += h.size;
          return p;
        };
        const parts = { files: head.files?.map(body), creds: head.creds?.map(body) };
        if (head.op === "launch") sawProtocol = head.v === 1 && offset === b.length;
        const reply = await op.call(head, parts);
        // 요청은 실제 클라이언트로 조립하고, 가짜 소켓은 시작 응답만 전달하지 않는다.
        if (head.op !== "launch") stream.emit("data", JSON.stringify(reply) + "\n");
        stream.emit("end");
      })().catch(() => stream.emit("end"));
    };
    queueMicrotask(() => stream.emit("connect"));
    return Object.assign(stream, {
      setEncoding() {},
      write(part: Buffer | string) { chunks.push(Buffer.from(part)); },
      end: finish,
      destroy() {},
    });
  });
  const call = (h: Record<string, unknown>, p?: Parameters<typeof callTaskOp>[1]) =>
    callTaskOp(h, p, { sock: path.join(op.root, "fake.sock"), timeoutMs: 1000 });
  op.launch = "lost";
  const old = op.seat({ op: call });
  await Promise.all([old.start(alice, runId, job("chatgpt", 3600)), old.start(alice, runId, job("chatgpt", 3600))]);
  assert.ok(sawProtocol && op.checkedLaunch);
  const launch = op.calls.find((v) => v.op === "launch")!;
  const limits = launch.limits as { runtime_sec: number };
  assert.ok(launch.harness === "codex" && limits.runtime_sec === DIRECT_COLLECT_MANAGED_MAX_JOB_SEC + 30);
  assert.equal(count(op, "launch"), 1);
  const [unit, record] = op.only;
  const next = op.seat({ op: call, login: async () => { assert.fail("같은 실행에서 자격을 다시 빌렸습니다"); } });
  await next.start(alice, runId, job("chatgpt", 3600));
  assert.equal((await next.read(alice, runId)).state, "running");
  assert.equal(await next.reap(alice, runId), false);
  assert.equal(count(op, "reap"), 0);
  await writeStream(record.dir, capture + "\n" + summary("chatgpt") + "\n" + end(record.nonce));
  record.active = "inactive";
  const done = await next.read(alice, runId);
  assert.ok(done.state === "done" && done.exit === 0 && !done.output.truncated && done.output.files.length === 1);
  assert.equal(await next.reap(alice, runId), true);
  assert.ok(op.calls.some((v) => v.op === "reap" && v.unit === unit));
  assert.equal((await next.read(alice, runId)).state, "missing");
}));

test("다른 nonce의 종료 줄과 다른 프로필의 메타·출력을 신뢰하지 않는다", () => withOp(async (op) => {
  await op.seat().start(alice, runId, job());
  const [unit, record] = op.only;
  const other = record.nonce.slice(0, -1) + (record.nonce.endsWith("0") ? "1" : "0");
  await writeStream(record.dir, capture + "\n" + summary() + "\n" + end(other));
  const restarted = op.seat();
  assert.equal((await restarted.read(alice, runId)).state, "running");
  record.active = "failed";
  const failed = await restarted.read(alice, runId);
  assert.ok(failed.state === "done" && failed.output.files.length === 0 && failed.exit === null && !String(failed.reason).includes(raw));
  const metaPath = path.join(record.dir, "out", "meta.json");
  const meta = JSON.parse(await fs.readFile(metaPath, "utf8"));
  await fs.writeFile(metaPath, JSON.stringify({ ...meta, profile: "context" }));
  assert.equal((await restarted.read(alice, runId)).state, "missing");
  assert.equal(await restarted.reap(alice, runId, true), false);
  assert.ok(!op.calls.some((v) => (v.op === "reap" || v.op === "stop") && v.unit === unit));
}));

test("재시작 뒤 테넌트·구성원과 프로필을 가르고 자기 실행만 중단한다", () => withOp(async (op) => {
  await op.seat().start(alice, runId, job());
  const [unit, record] = op.only;
  const otherDir = record.dir.replace(/-c1$/, "-a1");
  await fs.mkdir(otherDir);
  const restarted = op.seat();
  const otherTenant = op.seat({ workspace: () => ({ slug: "example-tenant", id: "another-tenant" }) });
  assert.equal((await restarted.read(bob, runId)).state, "missing");
  assert.equal((await otherTenant.read(alice, runId)).state, "missing");
  await restarted.reap(bob, runId, true);
  await otherTenant.reap(alice, runId, true);
  assert.equal(count(op, "stop"), 0);
  assert.equal(await restarted.reap(alice, runId, true), false);
  assert.equal(count(op, "stop"), 1);
  assert.equal(op.calls.find((v) => v.op === "stop")?.unit, unit);
  record.active = "failed";
  assert.equal(await restarted.reap(alice, runId, true), true);
  assert.ok((await fs.stat(otherDir)).isDirectory());
  assert.ok(op.credential?.every((v) => v === 0));
}));

test("종료 상태를 읽은 뒤 종료 줄을 다시 확인하고 긴 출력은 잘림으로 반환한다", () => withOp(async (op) => {
  const seat = op.seat();
  await seat.start(alice, runId, job());
  const [, record] = op.only;
  op.onStatus = async () => {
    record.active = "inactive";
    await writeStream(record.dir, capture + "\n" + summary() + "\n" + " ".repeat(24 * 1024 * 1024) + "\n" + end(record.nonce));
  };
  const r = await seat.read(alice, runId);
  assert.ok(r.state === "done" && r.exit === 0 && r.output.truncated && r.output.files.length === 1);
  assert.ok(r.state === "done" && !String(r.reason).includes(raw));
}));

test("프로필이 없거나 실행 수가 찼을 때 원문 없이 실패하고, 미확인은 재실행하지 않는다", () => withOp(async (op) => {
  op.hasProfile = false;
  await assert.rejects(op.seat().start(alice, runId, job()), { status: 503 });
  assert.equal(count(op, "launch"), 0);
  op.hasProfile = true;
  op.launch = "busy";
  await assert.rejects(op.seat().start(alice, runId, job()), (e) =>
    (e as { status?: number }).status === 429 && !String(e).includes(raw));
  op.launch = "unknown";
  await assert.rejects(op.seat().start(alice, runId, job()), DirectCollectStartUnconfirmedError);
  assert.equal(count(op, "launch"), 2);
}));

async function until<T>(read: () => Promise<T>, ready: (r: T) => boolean): Promise<T> {
  for (let i = 0; i < 80; i++) {
    const r = await read();
    if (ready(r)) return r;
    await pause(25);
  }
  assert.fail("가짜 실행이 제때 끝나지 않았습니다");
}

test("셀프호스트는 전용 홈에서 돌아가고 재시작과 개별 중단 뒤 결과를 읽고 지운다", () =>
  inScratch("direct-seat-local-", async (root) => {
    const home = path.join(root, "box_alice");
    await fs.mkdir(home, { mode: 0o700 });
    const fakeRunner = Buffer.from(`
      import fs from "node:fs";
      import path from "node:path";
      const plan = JSON.parse(fs.readFileSync(new URL("./job.json", import.meta.url)));
      const login = path.join(process.env.CREDENTIALS_DIRECTORY, "login");
      if (!fs.readFileSync(login, "utf8").includes("synthetic-login") || (fs.statSync(login).mode & 0o777) !== 0o600) process.exit(2);
      if (process.env.HOME !== process.cwd()) process.exit(3);
      const done = () => { process.stdout.write(${JSON.stringify(summary("claude", 0) + "\n")}); };
      process.once("SIGTERM", () => { clearTimeout(t); done(); });
      const t = setTimeout(done, plan.timeoutSec === 31 ? 3500 : 500);
    `);
    const make = () => new FakeOp(root).seat({
      mode: () => "local",
      op: async () => { assert.fail("셀프호스트가 중앙 op를 호출했습니다"); },
      ownerHome: async (user) => user.userId === alice.userId ? { osUser: "box_alice", home } : null,
      runner: async () => fakeRunner,
      member: async <T>(osUser: string, source: string, input: unknown): Promise<T> => {
        assert.equal(osUser, "box_alice");
        return new Promise<T>((resolve, reject) => {
          const c = spawn(process.execPath, ["-e", source], { env: { HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
          const chunks: Buffer[] = [];
          c.stdout.on("data", (b: Buffer) => chunks.push(b));
          c.stdin.on("error", () => reject(new Error("가짜 멤버 입력 실패")));
          c.on("error", () => reject(new Error("가짜 멤버 실행 실패")));
          c.on("close", (code) => {
            if (code !== 0) return reject(new Error("가짜 멤버 실행 실패"));
            try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as T); }
            catch { reject(new Error("가짜 멤버 응답 형식 오류")); }
          });
          c.stdin.end(JSON.stringify(input));
        });
      },
    });
    const other = "cr-20261216000001-aaaaaa";
    const first = make();
    await assert.rejects(first.start(bob, runId, job("chatgpt")), { status: 409 });
    await first.start(alice, runId, job("claude", 31));
    await first.start(alice, other, job("claude", 32));
    const restarted = make();
    assert.equal(await restarted.reap(alice, runId, false), false);
    assert.equal(await restarted.reap(alice, runId, true), false);
    const stopped = await until(() => restarted.read(alice, runId), (r) => r.state === "done");
    assert.ok(stopped.state === "done" && stopped.output.truncated && stopped.reason?.includes("중단"));
    const saved = await until(() => restarted.read(alice, other), (r) => r.state === "done");
    assert.ok(saved.state === "done" && saved.exit === 0 && !saved.output.truncated);
    const slots = path.join(home, ".lively", "direct-collect");
    for (const dir of await fs.readdir(slots)) {
      assert.equal((await fs.stat(path.join(slots, dir))).mode & 0o777, 0o700);
      await assert.rejects(fs.stat(path.join(slots, dir, "credentials")), { code: "ENOENT" });
    }
    assert.equal(await restarted.reap(alice, runId), true);
    assert.equal(await restarted.reap(alice, other), true);
    assert.equal((await fs.readdir(slots)).length, 0);
  }));
