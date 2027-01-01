import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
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
import { installTenantSlugResolver, tenantSlug } from "./catalog.js";
import {
  DIRECT_COLLECT_MANAGED_MAX_JOB_SEC, DirectCollectStartUnconfirmedError, directCollectionAvailable, directCollectOwnerAvailable,
  makeDirectCollectSeat, managedDirectCollection, readDirectCollectSeat, reapDirectCollectSeat, startDirectCollectSeat,
} from "./direct-collect-seat.js";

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

  seat(over: Partial<NonNullable<Parameters<typeof makeDirectCollectSeat>[0]>> = {}, allowManagedStart: boolean | (() => boolean) = true) {
    return makeDirectCollectSeat({
      mode: () => "managed",
      workspace: () => ({ slug: "example-tenant", id: "fixture-tenant" }),
      root: () => this.root, sandboxAvailable: () => true, now: () => this.now,
      op: this.call, readMany: (reqs) => localTaskFs.readMany(reqs), runner: async () => Buffer.from("// 가짜 실행기"),
      login: async () => Buffer.from("synthetic-login"),
      ownerHome: async () => ({ osUser: "box_alice", home: "/synthetic/box_alice" }),
      member: async () => { assert.fail("관리형 실행이 셀프호스트로 내려갔습니다"); },
      ...over,
    }, { allowManagedStart });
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
const plain503 = (err: unknown): boolean => !(err instanceof DirectCollectStartUnconfirmedError)
  && (err as { status?: number }).status === 503 && !String(err).includes(raw);

//  (#6533) 사양이 바뀌었다 — 종전엔 «제품은 관리형에서 시작을 거절한다»(403)였다. 윤상민 2026-12-17 «매니지드에서 되게해 … 약관 상 ㄱㅊ음».
//   이제 실제 매니지드 배포(코드 루트 · 세션 보장 훅)에서는 관리형 자리로 시작한다. 실행기 소켓이 없으면 거절이 아니라 «자리 없음»(503)이다.
test("제품은 매니지드 배포에서 관리형 자리로 시작한다 — 실행기 소켓이 없으면 403 이 아니라 503 · 조회와 회수는 관리형 실행기에 묻는다", (t) =>
  inScratch("direct-seat-product-", async (root) => {
    const names = ["LIVELY_CODE_ROOT", "LIVELY_TASK_DATA_ROOT", "LIVELY_NODE_TOKEN"] as const;
    const original = names.map((key) => process.env[key]);
    const slug = tenantSlug();
    let calls = 0;
    t.mock.method(net, "createConnection", () => { calls++; throw new Error("가짜 관리형 실행기"); });
    process.env.LIVELY_CODE_ROOT = root;
    process.env.LIVELY_TASK_DATA_ROOT = root;
    delete process.env.LIVELY_NODE_TOKEN;
    installTenantSlugResolver(() => "fixture-product");
    try {
      assert.equal(managedDirectCollection(), true, "코드 루트가 있으면 매니지드 배포다");
      assert.equal(directCollectionAvailable(), true, "매니지드 배포에서도 새 직접 수집을 연다");
      await assert.rejects(startDirectCollectSeat(alice, runId, job()), { status: 503, message: /실행 자리를 준비하지 못했습니다/ });
      assert.equal(calls, 1, "빈 자리인지 상태를 한 번 묻다가 실행기에 닿지 못해 멈춘다 — 시작(launch)까지 가지 않는다");
      assert.equal((await readDirectCollectSeat(alice, runId)).state, "unknown", "실행기에 닿지 못하면 «모름» 이다 — 없다고 단정하지 않는다");
      assert.equal(await reapDirectCollectSeat(alice, runId, true), false);
      assert.ok(calls > 0, "조회는 관리형 실행기에 묻는다(종전처럼 로컬로 내려가지 않는다)");
    } finally {
      installTenantSlugResolver(() => slug);
      names.forEach((key, i) => {
        const value = original[i];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      });
    }
  }));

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
  assert.equal((await restarted.read(alice, runId)).state, "unknown");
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

test("관리형 상태 호출이 끊겨도 원문을 회수하지 않고, 종료를 확인한 뒤 읽는다", () => withOp(async (op) => {
  await op.seat().start(alice, runId, job());
  const seat = op.seat({ op: async (h, parts, opts) => h.op === "status"
    ? { ok: false, code: "op_timeout", error: raw } : op.call(h, parts, opts) });
  assert.equal((await seat.read(alice, runId)).state, "unknown");
  assert.equal(await seat.reap(alice, runId, true), false);
  assert.equal(count(op, "stop"), 0);
  const [, record] = op.only;
  await writeStream(record.dir, capture + "\n" + summary() + "\n" + end(record.nonce));
  const recovered = await seat.read(alice, runId);
  assert.ok(recovered.state === "done" && !recovered.output.truncated && recovered.output.files.length === 1);
}));

test("관리형 파일 읽기 실패와 출력 상한보다 짧은 읽기를 완료나 유실로 확정하지 않는다", () => withOp(async (op) => {
  const normal = op.seat();
  await normal.start(alice, runId, job());
  const [, record] = op.only;
  record.active = "failed";
  await writeStream(record.dir, capture + "\n" + summary() + "\n" + end(record.nonce));
  for (const key of ["meta", "tail", "stream"]) {
    const seat = op.seat({ readMany: async (requests) => {
      const files = await localTaskFs.readMany(requests);
      // 공용 task_fs는 파일이 있어도 읽기에 실패하면 null을 돌려준다.
      if (requests.some((r) => r.key === key)) files[key] = null;
      return files;
    } });
    assert.equal((await seat.read(alice, runId)).state, "unknown", key);
    if (key !== "stream") assert.equal(await seat.reap(alice, runId, true), false);
  }
  const short = op.seat({ readMany: async (requests) => {
    const files = await localTaskFs.readMany(requests);
    if (files.stream) files.stream.buf = files.stream.buf.subarray(0, 1);
    return files;
  } });
  assert.equal((await short.read(alice, runId)).state, "unknown");
  const recovered = await normal.read(alice, runId);
  assert.ok(recovered.state === "done" && !recovered.output.truncated && recovered.output.files.length === 1);
}));

test("관리형은 첫 상태 조회 실패나 소유 미확인에서 시작을 보내지 않고 일반 503을 낸다", () => withOp(async (op) => {
  const replies = [
    { ok: false, code: "op_unreachable", error: raw },
    { ok: true, unit: "lvly-task-example-tenant-1-a1", load: "not-found", active: "inactive" },
    { ok: true, load: "loaded", active: "active" },
  ];
  for (const r of replies) {
    const seat = op.seat({ op: async (h, parts, opts) => h.op === "status"
      ? { unit: h.unit, ...r } : op.call(h, parts, opts) });
    await assert.rejects(seat.start(alice, runId, job()), plain503);
  }
  assert.equal(count(op, "launch"), 0);
}));

test("관리형 시작 응답 유실 뒤 조회도 실패했으면 시작 미확인으로 남긴다", () => withOp(async (op) => {
  op.launch = "unknown";
  const seat = op.seat({ readMany: async (requests) => {
    if (count(op, "launch")) throw new Error(raw);
    return localTaskFs.readMany(requests);
  } });
  await assert.rejects(seat.start(alice, runId, job()), DirectCollectStartUnconfirmedError);
  assert.equal(count(op, "launch"), 1);
}));

test("셀프호스트 중계 불능과 응답 오류는 읽기 미확인 및 시작 전 일반 503으로 반환한다", () => withOp(async (op) => {
  let errorReply = false;
  const seat = op.seat({ mode: () => "local", member: async <T>(_os: string, _js: string, data: unknown) => {
    assert.ok((data as { op: string }).op !== "start");
    if (!errorReply) throw new Error(raw);
    return { state: "error" } as T;
  } });
  assert.equal((await seat.read(alice, runId)).state, "unknown");
  errorReply = true;
  assert.equal((await seat.read(alice, runId)).state, "unknown");
  await assert.rejects(seat.start(alice, runId, job()), plain503);
}));

test("셀프호스트에서 시작 요청을 보낸 뒤 중계가 끊기면 시작 미확인으로 남긴다", () => withOp(async (op) => {
  let sent = false;
  const seat = op.seat({ mode: () => "local", member: async <T>(_os: string, _js: string, data: unknown) => {
    if ((data as { op: string }).op === "start") {
      sent = true;
      throw new Error(raw);
    }
    return { state: sent ? "error" : "missing" } as T;
  } });
  await assert.rejects(seat.start(alice, runId, job()), DirectCollectStartUnconfirmedError);
}));

test("시작 요청을 보내기 전에 소켓 연결이나 멤버 실행기가 실패하면 일반 503을 낸다", () => withOp(async (op) => {
  const managed = op.seat({ op: async (h, parts, opts) => h.op === "launch"
    ? { ok: false, code: "op_unreachable", error: "ECONNREFUSED" } : op.call(h, parts, opts) });
  const local = op.seat({ mode: () => "local", member: async <T>(_os: string, _js: string, data: unknown) => {
    if ((data as { op: string }).op === "start") throw Object.assign(new Error(raw), { code: "ENOENT" });
    return { state: "missing" } as T;
  } });
  await Promise.all([managed, local].map((seat) => assert.rejects(seat.start(alice, runId, job()), plain503)));
}));

test("매니지드도 준비 중 동의가 바뀌면 실행 요청을 보내지 않는다", () => withOp(async (op) => {
  const denial = new Error("동의 철회");
  const login = Buffer.from("synthetic-login");
  const seat = op.seat({ login: async () => login });
  await assert.rejects(seat.start(alice,runId,job(),async () => { throw denial; }), e => e === denial);
  assert.equal(count(op,"launch"),0);
  assert.ok(login.every(byte => byte === 0));
}));

test("매니지드에서 실행 직전 권한을 확인하고 응답이 끊긴 경우 잠금을 풀고 조회한다", () => withOp(async (op) => {
  let held = false;
  const guards: boolean[] = [];
  op.launch = "lost";
  const seat = op.seat({
    op: async (header, parts, options) => {
      if (header.op === "launch") guards.push(held);
      else assert.equal(held,false);
      return op.call(header,parts,options);
    },
  });
  await seat.start(alice,runId,job(),async launch => {
    held = true;
    try { return await launch(); } finally { held = false; }
  });
  assert.deepEqual(guards,[true]);
}));

test("로컬 시작 잠금 안에서 멤버 시작 요청만 보내고 응답 유실 조회는 잠금을 풀고 한다", () => withOp(async (op) => {
  const calls: Array<[string, boolean]> = [];
  let held = false;
  let sent = false;
  const seat = op.seat({
    mode: () => "local",
    login: async () => { calls.push(["login", held]); return Buffer.from("synthetic-login"); },
    member: async <T>(_os: string, _js: string, data: unknown) => {
      const { op: request } = data as { op: string };
      calls.push([request, held]);
      if (request === "start") {
        sent = true;
        throw new Error("가짜 시작 응답 유실");
      }
      return { state: sent ? "running" : "missing", harness: "claude" } as T;
    },
  });
  await seat.start(alice, runId, job(), async (launch) => {
    held = true;
    try { return await launch(); }
    finally { held = false; }
  });
  assert.deepEqual(calls, [["status", false], ["login", false], ["start", true], ["status", false]]);
}));

test("시작 권한 콜백의 오류를 그대로 돌려주고 멤버에게 시작을 보내지 않는다", () => withOp(async (op) => {
  const denial = Object.assign(new Error("가짜 시작 권한 거절"), { code: "EPERM" });
  const login = Buffer.from("synthetic-login");
  const calls: string[] = [];
  const seat = op.seat({
    mode: () => "local",
    login: async () => { calls.push("login"); return login; },
    member: async <T>(_os: string, _js: string, data: unknown) => {
      calls.push((data as { op: string }).op);
      return { state: "missing" } as T;
    },
  });
  await assert.rejects(seat.start(alice, runId, job(), async () => { throw denial; }), (error) => error === denial);
  assert.deepEqual(calls, ["status", "login"]);
  assert.ok(login.every((byte) => byte === 0));
}));

function localMember(home: string) {
  return async <T>(osUser: string, source: string, input: unknown): Promise<T> => {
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
  };
}

test("예약 전 같은 구성원 실행 경계에서 계정의 실제 홈을 확인한다", () =>
  inScratch("direct-seat-owner-", async (root) => {
    const home = path.join(root, "box_alice");
    const check = {
      mode: () => "local" as const,
      ownerHome: async () => ({ osUser: "box_alice", home }),
      member: localMember(home),
    };
    assert.equal(await directCollectOwnerAvailable(alice, check), false);
    await fs.mkdir(home, { mode: 0o700 });
    assert.equal(await directCollectOwnerAvailable(alice, check), true);
    assert.deepEqual(await fs.readdir(home), []);
    assert.equal(await directCollectOwnerAvailable(alice, { ...check, member: localMember(root) }), false);
    assert.equal(await directCollectOwnerAvailable(alice, { ...check, mode: () => "managed" }), false);
  }));

function localStage(root: string, id = runId) {
  const home = path.join(root, "box_alice");
  const workspace = { slug: "example-tenant", id: "fixture-tenant" };
  const digest = createHash("sha256").update(JSON.stringify([workspace.id, workspace.slug, alice.userId, id])).digest("hex");
  const dir = path.join(home, ".lively", "direct-collect", digest);
  const seat = new FakeOp(root).seat({
    mode: () => "local", workspace: () => workspace,
    ownerHome: async () => ({ osUser: "box_alice", home }), member: localMember(home),
  });
  return { dir, digest, home, seat };
}
const ageStage = (file: string) => fs.utimes(file, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));

test("제품은 실행 뒤 관리형 소켓이 나타나도 재시작 뒤 로컬 결과를 읽고 회수한다", (t) => withOp(async (op) => {
  const { dir, digest, home } = localStage(op.root);
  const socket = path.join(op.root, "fake-op.sock");
  const names = ["LIVELY_CODE_ROOT", "LIVELY_NODE_TOKEN", "LIVELY_SESSION_ENSURE",
    "LIVELY_MEMBER_EXEC", "LIVELY_TMUX_EXEC", "LIVELY_TASK_OP_SOCK"];
  const original = names.map((key) => process.env[key]);
  t.after(() => names.forEach((key, i) => {
    const value = original[i];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }));
  for (const key of names) delete process.env[key];
  process.env.LIVELY_TASK_OP_SOCK = socket;
  const make = () => op.seat({
    mode: () => directCollectionAvailable() ? "local" : "managed",
    ownerHome: async () => ({ osUser: "box_alice", home }),
    member: localMember(home),
  }, false);
  assert.equal(directCollectionAvailable(), true);
  const nonce = digest.slice(13, 45) + "a".repeat(32);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify({ nonce, harness: "claude", created: Date.now() }), { mode: 0o600 });
  assert.equal((await make().read(alice, runId)).state, "unknown");
  await fs.writeFile(path.join(dir, "exit.json"), JSON.stringify({ nonce, code: 0, clipped: false, result: "success" }), { mode: 0o600 });
  await fs.writeFile(path.join(dir, "stream.jsonl"), capture + "\n" + summary() + "\n", { mode: 0o600 });
  // 제품의 소켓 경로 존재 판정만 바꾼다. 실제 소켓이나 중계는 실행하지 않는다.
  await fs.writeFile(socket, "", { mode: 0o600 });
  assert.equal(directCollectionAvailable(), false);
  const restarted = make();
  await assert.rejects(restarted.start(alice, runId, job()), { status: 403 });
  const result = await restarted.read(alice, runId);
  const reaped = await restarted.reap(alice, runId);
  assert.ok(result.state === "done" && result.exit === 0 && result.output.files.length === 1 && !result.output.truncated);
  assert.equal(reaped, true);
  assert.equal((await restarted.read(alice, runId)).state, "missing");
  assert.equal(op.calls.length, 0);
}));

test("메타 없이 비어 있는 준비 자리는 유예를 지나 유실과 안전 회수로 이행한다", () =>
  inScratch("direct-seat-empty-stage-", async (root) => {
    const { dir, seat } = localStage(root);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    assert.equal((await seat.read(alice, runId)).state, "unknown");
    assert.equal(await seat.reap(alice, runId, true), false);
    await ageStage(dir);
    const result = await seat.read(alice, runId);
    assert.ok(result.state === "done" && result.exit === null && result.output.files.length === 0 && result.output.truncated);
    assert.equal(await seat.reap(alice, runId), true);
    assert.equal((await seat.read(alice, runId)).state, "missing");
  }));

for (const [description, contents] of [["빈", ""], ["중간까지만 쓰인", '{"nonce":"']]) {
  test(`${description} 임시 메타는 작성자가 사라지고 유예가 지나면 유실로 읽고 회수한다`, () =>
    inScratch("direct-seat-orphan-meta-", async (root) => {
      const { dir, seat } = localStage(root);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const draft = path.join(dir, "meta.json.2147483647");
      await fs.writeFile(draft, contents, { mode: 0o600 });
      assert.equal((await seat.read(alice, runId)).state, "unknown");
      await ageStage(dir);
      assert.equal((await seat.read(alice, runId)).state, "unknown");
      assert.equal(await seat.reap(alice, runId, true), false);
      await ageStage(draft);
      const result = await seat.read(alice, runId);
      assert.ok(result.state === "done" && result.exit === null && result.output.truncated);
      assert.equal(await seat.reap(alice, runId), true);
      assert.equal((await seat.read(alice, runId)).state, "missing");
    }));
}

test("소유가 확인된 미완성 메타는 회수하고 실행 흔적이나 살아 있는 작성자가 있으면 보존한다", () =>
  inScratch("direct-seat-meta-stage-", async (root) => {
    const { dir, digest, seat } = localStage(root);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const nonce = digest.slice(13, 45) + "a".repeat(32);
    const draft = JSON.stringify({ nonce, harness: "claude", created: Date.now() - 120_000 });
    const active = path.join(dir, `meta.json.${process.pid}`);
    await fs.writeFile(active, draft, { mode: 0o600 });
    await ageStage(active);
    await ageStage(dir);
    assert.equal((await seat.read(alice, runId)).state, "unknown");
    assert.equal(await seat.reap(alice, runId, true), false);
    // 신호를 보내지 않고 부재를 확인할 수 있는 PID로 중단된 준비를 흉내 낸다.
    const orphan = path.join(dir, "meta.json.2147483647");
    await fs.rename(active, orphan);
    const runner = path.join(dir, "run.mjs");
    await fs.writeFile(runner, "// 가짜 실행 흔적", { mode: 0o600 });
    await ageStage(dir);
    assert.equal((await seat.read(alice, runId)).state, "unknown");
    assert.equal(await seat.reap(alice, runId, true), false);
    assert.ok((await fs.stat(runner)).isFile());
    assert.ok((await fs.stat(orphan)).isFile());
    await fs.unlink(runner);
    await ageStage(dir);
    const result = await seat.read(alice, runId);
    assert.ok(result.state === "done" && result.exit === null && result.output.truncated);
    assert.equal(await seat.reap(alice, runId), true);
    assert.equal((await seat.read(alice, runId)).state, "missing");
  }));

test("셀프호스트에서 손상된 상태와 읽을 수 없는 완료 출력을 유실로 확정하지 않는다", () =>
  inScratch("direct-seat-local-state-", async (root) => {
    const home = path.join(root, "box_alice");
    await fs.mkdir(home, { mode: 0o700 });
    const workspace = { slug: "example-tenant", id: "fixture-tenant" };
    const seat = new FakeOp(root).seat({
      mode: () => "local", workspace: () => workspace,
      ownerHome: async () => ({ osUser: "box_alice", home }), member: localMember(home),
    });
    assert.equal((await seat.read(alice, runId)).state, "missing");
    const digest = createHash("sha256").update(JSON.stringify([workspace.id, workspace.slug, alice.userId, runId])).digest("hex");
    const nonce = digest.slice(13, 45) + "a".repeat(32);
    const dir = path.join(home, ".lively", "direct-collect", digest);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify({ nonce, harness: "claude", created: Date.now() - 120_000 }));
    const worker = path.join(dir, "worker.json");
    await fs.writeFile(worker, JSON.stringify({ nonce, pid: -1, stamp: "fixture" }));
    assert.equal((await seat.read(alice, runId)).state, "unknown");
    assert.equal(await seat.reap(alice, runId, true), false);
    await fs.unlink(worker);
    const lost = await seat.read(alice, runId);
    assert.ok(lost.state === "done" && lost.exit === null && lost.output.truncated);
    const exit = path.join(dir, "exit.json");
    await fs.writeFile(exit, JSON.stringify({ nonce, code: null, clipped: true, result: "canceled" }));
    const canceled = await seat.read(alice, runId);
    assert.ok(canceled.state === "done" && canceled.reason?.includes("중단"));
    await fs.writeFile(exit, JSON.stringify({ nonce, code: 0, clipped: false, result: "success" }));
    assert.equal((await seat.read(alice, runId)).state, "unknown");
    await fs.writeFile(path.join(dir, "stream.jsonl"), capture + "\n" + summary() + "\n");
    const done = await seat.read(alice, runId);
    assert.ok(done.state === "done" && done.exit === 0 && !done.output.truncated && done.output.files.length === 1);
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
      member: localMember(home),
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

// ── (#6533) 매니지드에서 직접 수집을 연다 ─────────────────────────────────────────────
//  M1 매니지드의 실행 홈 확인 — 홈 자리가 풀리면 연다 · 홈이 없으면 닫는다 · 매니지드 배포가 아니면(실행기 소켓만 있는 박스) 닫는다
//  M2 관리형 시작 허용을 부를 때마다 판정한다 — 거짓이면 관리형 자리에서 403 · 참이면 관리형 실행기로 띄운다
test("M1 매니지드의 실행 홈 확인 — 홈 자리 · 매니지드 배포 여부로만 판정한다(구성원 OS 계정 스크립트를 부르지 않는다)", async () => {
  const managedCheck = {
    mode: () => "managed" as const,
    ownerHome: async () => ({ osUser: "box_alice", home: "/synthetic/box_alice" }),
    member: async () => { assert.fail("매니지드에서 구성원 OS 계정 스크립트를 불렀다"); },
  };
  assert.equal(await directCollectOwnerAvailable(alice, managedCheck, () => true), true);
  assert.equal(await directCollectOwnerAvailable(alice, { ...managedCheck, ownerHome: async () => null }, () => true), false);
  assert.equal(await directCollectOwnerAvailable(alice, managedCheck, () => false), false, "실행기 소켓만 있는 박스는 매니지드가 아니다");
  assert.equal(await directCollectOwnerAvailable({ ...alice, userId: "" }, managedCheck, () => true), false);
});

test("M2 관리형 시작 허용은 부를 때마다 판정한다 — 거짓이면 403 · 참이면 관리형 실행기로 띄운다", () => withOp(async (op) => {
  let allow = false;
  const s = op.seat({}, () => allow);
  await assert.rejects(s.start(alice, runId, job()), { status: 403 });
  assert.equal(count(op, "launch"), 0, "허용 전에는 실행기에 보내지 않는다");
  allow = true;
  await s.start(alice, runId, job());
  assert.equal(count(op, "launch"), 1, "허용 뒤에는 관리형 실행기로 띄운다");
}));
