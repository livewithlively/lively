// C1~C5: 파일·멤버 중계·개인 프로필 모두 임시 폴더에만 둔다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "login-ends-"));
process.env.HOME = path.join(root, "home");
process.env.USERPROFILE = process.env.HOME;
process.env.LIVELY_PROFILES_ROOT = path.join(root, "profiles");
process.env.LIVELY_MULTIPROFILE = "1";
process.env.LIVELY_MEMBER_ISOLATION = "on";
const relay = path.join(root, "relay.cjs");
const calls = path.join(root, "calls");
const person = "expiry-fixture";
const home = path.join(root, "homes", `box_${person}`, ".claude");
const file = path.join(home, ".credentials.json");
mkdirSync(home, { recursive: true });
writeFileSync(relay, `#!${process.execPath}
const fs = require("node:fs");
const cp = require("node:child_process");
const [owner, sep, command, ...argv] = process.argv.slice(2);
if (owner !== "box_expiry-fixture" || sep !== "--" || command !== "node") process.exit(8);
const target = JSON.parse(fs.readFileSync(0, "utf8"));
if (target !== "/home/box_expiry-fixture/.claude/.credentials.json") process.exit(9);
const result = cp.spawnSync(process.execPath, argv, { input: JSON.stringify(${JSON.stringify(file)}), encoding: "utf8" });
const clean = !/FIXTURE_VALUE/.test(result.stdout + result.stderr);
fs.appendFileSync(${JSON.stringify(calls)}, (clean ? "clean" : "leaked") + String.fromCharCode(10));
process.stdout.write(result.stdout || "");
process.exit(result.status ?? 1);
`);
chmodSync(relay, 0o700);
process.env.LIVELY_MEMBER_EXEC = relay;
const { readMemberClaudeLoginExpiry } = await import("./login-ends.js");
const { unfreezeExecTopology } = await import("../exec-topology.js");
const ends = Date.parse("2026-12-22T12:00:00.000Z");
const accessUntil = ends - 6 * 86_400_000;
const fixture = (extra: Record<string, unknown> = {}): string => JSON.stringify({
  claudeAiOauth: {
    accessToken: "ACCESS_FIXTURE_VALUE", refreshToken: "REFRESH_FIXTURE_VALUE",
    expiresAt: accessUntil, refreshTokenExpiresAt: ends, ...extra,
  },
});
const fingerprint = (p: string): string => createHash("sha256").update(readFileSync(p)).digest("hex");
const read = () => readMemberClaudeLoginExpiry(person);
const regression = async (name: string, check: () => Promise<void>): Promise<void> => {
  try { await check(); console.log(`ok ${name}`); }
  catch (err) { process.exitCode = 1; console.error(`실패 ${name}`, err); }
};
const safeRelayError = (err: unknown): boolean => err instanceof Error
  && !err.message.includes("FIXTURE_VALUE") && !err.message.includes(root);

try {
  writeFileSync(file, fixture());
  const before = fingerprint(file);
  const snapshot = await read();
  assert.ok(!JSON.stringify(snapshot).includes("FIXTURE_VALUE"), "자격이 반환됐습니다");
  assert.deepEqual(snapshot, { endsAt: ends, accessUntil, renewable: true, timeLimit: false });
  assert.equal(fingerprint(file), before);
  console.log("ok C1 멤버 중계에서 읽는 값과 원본 보존 확인");

  for (const [name, raw] of [
    ["파일 없음", null], ["빈 파일", ""], ["깨진 파일", "{\"claudeAiOauth\":{"],
    ["예전 로그인 파일", fixture({ refreshTokenExpiresAt: undefined })],
    ["초 단위", fixture({ refreshTokenExpiresAt: ends / 1000 })],
    ["문자열", fixture({ refreshTokenExpiresAt: String(ends) })],
    ["잘못 들어간 자격", fixture({ refreshTokenExpiresAt: "MISPLACED_FIXTURE_VALUE" })],
  ] as const) {
    if (raw === null) rmSync(file);
    else writeFileSync(file, raw);
    assert.equal(await read(), null, name);
    console.log(`ok C2 ${name}`);
  }

  writeFileSync(file, fixture({ expiresAt: accessUntil + 3_600_000, refreshToken: "ROTATED_FIXTURE_VALUE" }));
  assert.equal((await read())?.endsAt, ends);
  writeFileSync(file, fixture({ refreshTokenExpiresAt: ends + 1_000 }));
  assert.equal((await read())?.endsAt, ends + 1_000);
  console.log("ok C3 토큰 갱신과 다시 로그인한 경우를 구별");

  writeFileSync(file, fixture({ accessToken: "", refreshToken: {}, loginEnded: "time_limit" }));
  assert.deepEqual(await read(), { endsAt: ends, accessUntil: 0, renewable: false, timeLimit: true });
  writeFileSync(file, fixture({ expiresAt: null, refreshToken: " ", loginEnded: "revoked" }));
  assert.deepEqual(await read(), { endsAt: ends, accessUntil: null, renewable: false, timeLimit: false });
  assert.ok(readFileSync(calls, "utf8").trim().split("\n").every((line) => line === "clean"), "중계 출력에 자격이 있습니다");
  console.log("ok C4·C5 접근 상태와 공급자의 시간 제한 표식만 전달");

  await regression("R1 기한이 없어도 공급자의 종료 표시를 돌려준다", async () => {
    writeFileSync(file, fixture({ refreshTokenExpiresAt: undefined, loginEnded: "time_limit" }));
    const ended = await read();
    assert.equal(ended?.timeLimit, true);
    assert.equal(ended?.endsAt, null);
    assert.equal(ended?.accessUntil, accessUntil);
  });
  await regression("R2 중계 실행 실패는 자격 없음 대신 오류로 전달한다", async () => {
    process.env.LIVELY_MEMBER_EXEC = path.join(root, "unavailable");
    unfreezeExecTopology();
    await assert.rejects(read, safeRelayError);
  });
  await regression("R2 실제 중계 시간 초과에서 오류 원문을 버린다", async () => {
    const hung = path.join(root, "hung.cjs");
    writeFileSync(hung, `#!${process.execPath}
require("fs").readFileSync(0);
process.stderr.write("RELAY_FIXTURE_VALUE");
setInterval(() => {}, 60_000);
`, { mode: 0o700 });
    process.env.LIVELY_MEMBER_EXEC = hung;
    unfreezeExecTopology();
    await assert.rejects(read, safeRelayError);
  });

  delete process.env.LIVELY_MEMBER_EXEC;
  process.env.LIVELY_MEMBER_ISOLATION = "off"; // 테스트 컴퓨터의 격리 계정을 조회하지 않는다.
  unfreezeExecTopology();
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  try {
    const dir = path.join(process.env.LIVELY_PROFILES_ROOT, person, "claude");
    mkdirSync(dir, { recursive: true });
    const local = path.join(dir, ".credentials.json");
    writeFileSync(local, fixture());
    assert.equal((await read())?.endsAt, ends);
    const limit = 64 * 1024;
    const text = fixture({ label: "시험용" });
    const padTo = (size: number): string => text + " ".repeat(size - Buffer.byteLength(text));
    await regression("R4 지역 자격은 정확히 바이트 상한까지 읽는다", async () => {
      for (const size of [limit - 1, limit]) {
        writeFileSync(local, padTo(size));
        assert.equal((await read())?.endsAt, ends);
      }
      writeFileSync(local, padTo(limit + 1));
      assert.equal(await read(), null, "상한을 1바이트 넘은 정상 JSON도 읽지 않는다");
    });

    const afterFstat = async (change: () => void, check: () => Promise<void>) => {
      const original = fs.fstatSync;
      let changed = false;
      fs.fstatSync = ((fd: number) => {
        const stat = original(fd);
        if (!changed) { changed = true; change(); }
        return stat;
      }) as typeof fs.fstatSync;
      syncBuiltinESMExports();
      try {
        await check();
        assert.equal(changed, true, "열린 파일의 검사 시점에 시험 동작이 실행돼야 한다");
      } finally {
        fs.fstatSync = original;
        syncBuiltinESMExports();
      }
    };
    await regression("R4 검사 뒤 파일이 커져도 바이트 상한을 넘겨 읽지 않는다", async () => {
      writeFileSync(local, text);
      const original = fs.readSync;
      let bytesRead = 0;
      fs.readSync = ((fd: number, buffer: Buffer, offset: number, length: number, position: number | null) => {
        const count = original(fd, buffer, offset, length, position);
        bytesRead += count;
        return count;
      }) as typeof fs.readSync;
      syncBuiltinESMExports();
      try {
        await afterFstat(() => appendFileSync(local, " ".repeat(limit * 2)), async () => {
          assert.equal(await read(), null);
        });
        assert.equal(bytesRead, limit + 1, "상한을 넘는지 확인하는 한 바이트까지만 읽는다");
      } finally {
        fs.readSync = original;
        syncBuiltinESMExports();
      }
    });
    await regression("R4 열린 파일은 교체와 무관하며 다음 조회도 심링크를 따르지 않는다", async () => {
      writeFileSync(local, text);
      const oldPath = path.join(dir, "old.json");
      const replacement = path.join(dir, "replacement.json");
      writeFileSync(replacement, fixture({ refreshTokenExpiresAt: ends + 1_000 }));
      await afterFstat(() => {
        renameSync(local, oldPath);
        symlinkSync(replacement, local);
      }, async () => assert.equal((await read())?.endsAt, ends));
      assert.equal(await read(), null);
      rmSync(local);
    });
    const shared = path.join(process.env.HOME, ".claude");
    mkdirSync(shared, { recursive: true });
    writeFileSync(path.join(shared, ".credentials.json"), fixture());
    process.env.LIVELY_MULTIPROFILE = "0";
    assert.equal(await read(), null);
    console.log("ok C1·C2 개인 프로필은 지원하고 공유 로그인은 제외");
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
