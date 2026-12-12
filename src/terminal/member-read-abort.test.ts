// 읽기를 받는 쪽이 먼저 닫히면 읽기가 멈춘다(#6005 리뷰 N1) — 로컬 저장소 readTo · 멤버 저장소 memberReadTo(`cat`).
//  종전엔 pipe 가 풀기만 해서 로컬 읽기 스트림은 파일을 쥔 채, 멤버 `cat` 은 가득 찬 파이프에 영영 매달렸다(promise 도 안 끝났다).
//  zip 내려받기를 받다 끊거나 파일 내려받기를 끊을 때마다 하나씩 남는 자리다.
//
//   R1 로컬 readTo — 받는 쪽을 중간에 부숨       → 곧 끝난다(resolve) · 끝까지 읽지 않았다
//   R2 로컬 readTo — 정상                        → 내용 그대로 · resolve
//   M1 멤버 readTo(가짜 중계로 진짜 `cat`) — 부숨 → 곧 끝난다(resolve) · `cat` 프로세스가 없다
//   M2 멤버 readTo — 정상                        → 내용 그대로 · resolve(종료코드 0)
import { strict as assert } from "node:assert";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Writable } from "node:stream";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "read-abort-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const BIG = path.join(TMP, "big.bin");
const SIZE = 64 * 1024 * 1024;
{ const fd = fs.openSync(BIG, "w"); const b = crypto.randomBytes(1 << 20); for (let i = 0; i < SIZE >> 20; i++) fs.writeSync(fd, b); fs.closeSync(fd); }

/** 받는 쪽 — limit 바이트를 받으면 스스로 부서진다(받다 끊긴 브라우저). 느리게 받아 원본이 앞서 끝나지 않게 한다. */
function breaker(limit: number): { dest: Writable; got: () => number } {
  let got = 0;
  const dest = new Writable({ highWaterMark: 16 * 1024, write(c, _e, cb) { got += (c as Buffer).length; if (got >= limit) { cb(); this.destroy(); return; } setTimeout(cb, 2); } });
  dest.on("error", () => undefined);
  return { dest, got: () => got };
}
function sink(): { dest: Writable; buf: () => Buffer } {
  const parts: Buffer[] = [];
  return { dest: new Writable({ write(c, _e, cb) { parts.push(c as Buffer); cb(); } }), buf: () => Buffer.concat(parts) };
}
const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} — ${ms}ms 안에 끝나지 않았다(매달림)`)), ms))]);

const sha = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");

test("R1 · R2 로컬 readTo — 받는 쪽이 부서지면 곧 끝난다 / 정상이면 내용 그대로", async () => {
  process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "gw");
  for (const k of ["LIVELY_MEMBER_EXEC", "LIVELY_MEMBER_ISOLATION", "LIVELY_TENANT_ROOT_TEMPLATE", "LIVELY_TENANCY_MODE"]) delete process.env[k];
  const S = await import("../project/project-storage.js");
  const store = await S.projectStorage("project/93", null);
  assert.equal(store.osUser, null, "로컬 저장소(배선)");
  const b = breaker(256 * 1024);
  await within(store.readTo(BIG, b.dest), 3000, "로컬 readTo");
  assert.ok(b.got() < SIZE, "끝까지 읽지 않았다");
  const small = path.join(TMP, "small.txt");
  fs.writeFileSync(small, "작은 파일");
  const k = sink();
  await within(store.readTo(small, k.dest), 3000, "로컬 readTo(정상)");
  assert.equal(k.buf().toString("utf8"), "작은 파일");
});

test("M1 · M2 멤버 readTo(가짜 중계 → 진짜 cat) — 부서지면 곧 끝나고 cat 이 남지 않는다 / 정상이면 내용 그대로", { skip: process.platform === "win32" && "sh 없음" }, async () => {
  //  가짜 중계: `<relay> <osUser> -- <argv…>` 에서 앞 둘을 버리고 argv 를 그대로 exec 한다(cat 이 곧 그 프로세스).
  const relay = path.join(TMP, "relay.sh");
  const pidLog = path.join(TMP, "pids.txt");
  fs.writeFileSync(relay, `#!/bin/sh\necho $$ >> ${JSON.stringify(pidLog)}\nshift; shift\nexec "$@"\n`, { mode: 0o755 });
  process.env.LIVELY_MEMBER_EXEC = relay;
  const { unfreezeExecTopology } = await import("../exec-topology.js");
  unfreezeExecTopology();
  const { memberReadTo } = await import("./terminal-member-fs.js");
  const { memberExecConfigured } = await import("./terminal-isolation.js");
  assert.equal(memberExecConfigured(), true, "중계 설정이 먹었다(배선)");
  try {
    const b = breaker(256 * 1024);
    await within(memberReadTo("someone", BIG, b.dest), 3000, "멤버 readTo");
    assert.ok(b.got() < SIZE, "끝까지 읽지 않았다");
    const pid = Number(fs.readFileSync(pidLog, "utf8").trim().split("\n").pop());
    assert.ok(pid > 0, "중계가 실제로 불렸다(배선)");
    await new Promise((r) => setTimeout(r, 200));
    assert.throws(() => process.kill(pid, 0), "cat 프로세스가 남지 않았다");
    const k = sink();
    await within(memberReadTo("someone", path.join(TMP, "small.txt"), k.dest), 3000, "멤버 readTo(정상)");
    assert.equal(sha(k.buf()), sha(fs.readFileSync(path.join(TMP, "small.txt"))));
  } finally {
    delete process.env.LIVELY_MEMBER_EXEC;
    unfreezeExecTopology();
  }
});
