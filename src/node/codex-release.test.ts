import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexPlatform, codexUpdater, installed, parseRelease, releaseFeed, retireOldCopies, syncRelease, userPinned } from "./codex-release.js";
import { harnessLaunchArgv } from "../terminal/catalog.js";
import { nodeCodexBin, selectNodeCodex } from "../terminal/node-codex-bin.js";

const gateway = "https://test-1.app.lvly.io";
const feed = "https://app.lvly.io/cli/node-codex.json";
const platform = codexPlatform(process.platform, process.arch)!;
const posix = { skip: process.platform === "win32" };
const digest = (buf: Buffer) => "sha512-" + createHash("sha512").update(buf).digest("base64");
function fixture(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "node codex-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "install");
  const bin = path.join(home, "package", "vendor", platform.triple, "bin", platform.name);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  const requested: string[] = [];
  let manifest: unknown, bytes: Buffer;
  function release(version: string, actual = version, allowed = true, corrupt = false) {
    fs.writeFileSync(bin, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli ' + actual +
      '"; else test "$1" = "--no-daemon" && ' + String(allowed) + '; fi\n', { mode: 0o755 });
    bytes = execFileSync("tar", ["-czf", "-", "package"], { cwd: home });
    manifest = { schema: 1, version, integrity: { [platform.key]: digest(corrupt ? Buffer.alloc(0) : bytes) } };
  }
  const get: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init?.headers, undefined);
    requested.push(String(url));
    return url === feed ? Response.json(manifest) : new Response(new Uint8Array(bytes));
  };
  return { home, root, release, requested, get };
}

test("only managed workspace origins, exact versions and platform-specific packages", () => {
  assert.equal(releaseFeed(gateway), feed);
  assert.equal(releaseFeed("https://box.qa.lvly.io/"), "https://qa.lvly.io/cli/node-codex.json");
  for (const bad of ["http://a.app.lvly.io", "https://x.app.lvly.io.example", "https://localhost", "https://app.lvly.io"]) {
    assert.equal(releaseFeed(bad), null);
  }
  assert.equal(codexPlatform("linux", "arm"), null);
  for (const system of ["win32", "darwin", "linux"]) for (const cpu of ["x64", "arm64"]) {
    const p = codexPlatform(system, cpu)!;
    assert.equal(p.key, system + "-" + cpu);
    assert.equal(p.name, system === "win32" ? "codex.exe" : "codex");
    const data = { schema: 1, version: "0.178.0", integrity: { [p.key]: digest(Buffer.alloc(0)) } };
    assert.equal(parseRelease(data, p).version, data.version);
    for (const version of ["latest", "../0.180.0", "0.180.0-alpha", "0.180.0\n", 178]) {
      assert.throws(() => parseRelease({ ...data, version }, p));
    }
    assert.throws(() => parseRelease({ ...data, integrity: { other: data.integrity[p.key] } }, p));
  }
});

test("standalone manual pin and explicit opt-out are preserved", async t => {
  const { home } = fixture(t);
  const dir = path.join(home, ".codex", "packages", "standalone");
  assert.equal(await userPinned(home, {}), false);
  assert.equal(await userPinned(home, { LIVELY_CODEX_AUTO_UPDATE: "0" }), true);
  assert.equal(await userPinned(home, { CODEX_RELEASE: "0.170.0" }), true);
  fs.mkdirSync(path.join(dir, "current"), { recursive: true });
  assert.equal(await userPinned(home, {}), true);
  fs.writeFileSync(path.join(dir, "auto-update-version"), "other");
  assert.equal(await userPinned(home, {}), true);
  fs.writeFileSync(path.join(dir, "auto-update-version"), "current\n");
  assert.equal(await userPinned(home, {}), false);
});

test("verified selection survives broken archives, wrong binaries, unsupported flags and rollback", posix, async t => {
  const f = fixture(t);
  f.release("0.178.0");
  const first = await syncRelease(f.root, platform, feed, null, f.get);
  assert.equal(f.requested[1], "https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-" + platform.key + ".tgz");
  assert.deepEqual(await installed(f.root, platform), first);
  assert.equal(await syncRelease(f.root, platform, feed, first, f.get), first);
  assert.equal(f.requested.length, 3);
  for (const [version, actual, allowed, corrupt] of [
    ["0.99.0", "0.99.0", true, false], ["0.178.0", "0.178.0", true, true],
    ["0.180.0", "0.180.0", true, true], ["0.180.0", "0.179.0", true, false],
    ["0.180.0", "0.180.0", false, false],
  ] as const) {
    f.release(version, actual, allowed, corrupt);
    await assert.rejects(syncRelease(f.root, platform, feed, first, f.get));
    assert.deepEqual(await installed(f.root, platform), first);
    assert.equal(fs.readdirSync(f.root).length, 2);
  }
  f.release("0.180.0");
  const next = await syncRelease(f.root, platform, feed, first, f.get);
  assert.equal(next.version, "0.180.0");
  assert.notEqual(next.bin, first.bin);
  assert.ok(fs.existsSync(first.bin));
});

test("reconnect, new install, single flight, offline startup, retry and opt-out", posix, async t => {
  const f = fixture(t);
  f.release("0.178.0");
  let time = 0, offline = false;
  const errors: unknown[] = [];
  const env: NodeJS.ProcessEnv = {};
  const options = { ...f, gateway, local: true, env, now: () => time, select: selectNodeCodex,
    report: () => {}, failed: (e: unknown) => errors.push(e),
    get: (async (url, init) => offline ? new Response("", { status: 503 }) : f.get(url, init)) as typeof fetch };
  t.after(() => selectNodeCodex(undefined));
  await codexUpdater({ ...options, local: false })(true);
  await codexUpdater({ ...options, gateway: "http://localhost" })(true);
  const tick = codexUpdater(options);
  await tick(false);
  assert.equal(f.requested.length, 0);
  await Promise.all([tick(true), tick(true)]);
  await tick(true);
  assert.equal(f.requested.length, 2);
  const old = nodeCodexBin();
  assert.notEqual(old, "codex");
  await tick(true, true);
  assert.equal(f.requested.length, 3);
  offline = true;
  selectNodeCodex(undefined);
  const restart = codexUpdater(options);
  await restart(true);
  assert.equal(nodeCodexBin(), old);
  assert.equal(errors.length, 1);
  offline = false;
  f.release("0.179.0");
  time += 300_000;
  await restart(true);
  assert.notEqual(nodeCodexBin(), old);
  env.LIVELY_CODEX_AUTO_UPDATE = "0";
  time += 1_800_000;
  await restart(true);
  assert.equal(nodeCodexBin(), "codex");
});

test("new terminal, resume and fork select only the node binary and preserve --no-daemon", t => {
  t.after(() => selectNodeCodex(undefined));
  const bin = "/tmp/home with spaces/bin/codex";
  selectNodeCodex(bin);
  for (const args of [[], ["resume", "id"], ["fork", "id"]]) {
    const posixArgv = harnessLaunchArgv("codex", ["codex", ...args], "darwin");
    assert.deepEqual(posixArgv.slice(-1 - args.length), [bin, ...args]);
    assert.match(posixArgv[2]!, /--no-daemon/);
    assert.deepEqual(harnessLaunchArgv("codex", ["codex", ...args], "win32"), [bin, ...args, "--no-daemon"]);
  }
  assert.deepEqual(harnessLaunchArgv("claude", ["claude"], "win32"), ["claude"]);
  assert.deepEqual(harnessLaunchArgv("codex", ["sh"], "win32"), ["sh"]);
});

test("repair missing binary and retain active, previous and unrelated files", posix, async t => {
  const f = fixture(t);
  f.release("0.178.0");
  const first = await syncRelease(f.root, platform, feed, null, f.get);
  fs.unlinkSync(first.bin);
  const second = await syncRelease(f.root, platform, feed, first, f.get);
  assert.notEqual(first.bin, second.bin);
  const dir = path.join(f.root, path.relative(f.root, first.bin).split(path.sep)[0]!);
  fs.utimesSync(path.join(dir, "lively-release"), 1, 1);
  f.release("0.179.0");
  const third = await syncRelease(f.root, platform, feed, second, f.get);
  const unknown = path.join(f.root, "release-000000");
  fs.mkdirSync(unknown);
  await retireOldCopies(f.root, platform, third.bin, async () => false);
  assert.ok(fs.existsSync(dir));
  await retireOldCopies(f.root, platform, third.bin, async () => true);
  assert.ok(!fs.existsSync(dir));
  for (const keep of [unknown, second.bin, third.bin]) assert.ok(fs.existsSync(keep));
});

test("missing executable plus failed download falls back to user's Codex and clears reported version", posix, async t => {
  const f = fixture(t);
  f.release("0.178.0");
  let offline = false, active: string | undefined, version: string | undefined;
  const tick = codexUpdater({ ...f, gateway, local: true, env: {},
    select: (bin, v) => { active = bin; version = v; }, report: () => {}, failed: () => {},
    get: (async (url, init) => offline ? new Response("", { status: 503 }) : f.get(url, init)) as typeof fetch });
  await tick(true, true);
  assert.ok(active);
  fs.unlinkSync(active);
  offline = true;
  await tick(true, true);
  assert.equal(active, undefined);
  assert.equal(version, undefined);
});
