// C1~C5: 파일·멤버 중계·개인 프로필 모두 임시 폴더에만 둔다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  process.env.LIVELY_MEMBER_EXEC = path.join(root, "unavailable");
  unfreezeExecTopology();
  assert.equal(await read(), null);
  console.log("ok C2 중계 실패");

  delete process.env.LIVELY_MEMBER_EXEC;
  process.env.LIVELY_MEMBER_ISOLATION = "off"; // 테스트 컴퓨터의 격리 계정을 조회하지 않는다.
  unfreezeExecTopology();
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  try {
    const dir = path.join(process.env.LIVELY_PROFILES_ROOT, person, "claude");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, ".credentials.json"), fixture());
    assert.equal((await read())?.endsAt, ends);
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
