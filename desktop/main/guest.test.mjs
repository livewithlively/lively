// #6707 — 이 컴퓨터의 격리 실행: 판단(guest-policy) · 받기(guest-files) · 제어(guest) · 앱 연결(guest-app · guest-bridge).
//  실행기는 가짜 프로세스로 바꾼다. 게스트가 하는 답을 흉내 내고, 무엇을 어떤 순서로 불렀는지를 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { accountKey, ALLOW_SANDBOX, failureOf, folderName, guestMemory, guestSize, readinessOf, readRelease, REASON_TEXT, reasonText, retryDelay, SANDBOX_EXE, shouldStop, smallerMemory } from "./guest-policy.mjs";
import { doubtRelease, ensureDisk, ensureRelease, haveRelease } from "./guest-files.mjs";
import { createGuest, ownAddresses, steadyLink } from "./guest.mjs";
import { createGuestApp, runnerPath } from "./guest-app.mjs";
import { enableSpec, folderSpec, parseAccounts, parseFolderId, parseHarnesses, parseMemory, parseOn, platformSpec, preparedBanner } from "./guest-bridge.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "liv-guest-"));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const BODY = { vmlinuz: Buffer.from("커널"), "system.squashfs": Buffer.alloc(300_000, 7) };
const releaseOf = (version = "2026.1-1", body = BODY) => ({
  version, base: "https://files.test/", platforms: { "win32-x64": { session: "0c400d28", files: Object.entries(body).map(([name, b]) => ({ name, size: b.length, sha256: sha(b) })),
    harnesses: [{ id: "claude", name: "Claude Code", vendor: "Anthropic", version: "1", bytes: 10, files: [], links: {}, bin: "claude" }, { id: "codex", name: "Codex", vendor: "OpenAI", version: "1", bytes: 10, files: [], links: {}, bin: "codex" }] } },
});
//  제어 시험은 어느 운영체제에서 돌려도 윈도우 판으로 한다. 맥의 희소 디스크는 윈도우 러너에서 만들 수 없고(자리를 다 차지한다), 순서와 규칙은 두 판이 같다.
const KEY = "win32-x64", HERE = { platform: "win32", arch: "x64", kernel: "10.0.26200", diskFree: async () => 100_000 }, release = (...a) => readRelease(releaseOf(...a), KEY);
/** 이름으로 파일을 내주는 서버. 이어받기를 지원한다. hits 에 받은 범위가 남는다. */
const server = (body = BODY, hits = []) => Object.assign(async (url, o = {}) => {
  o.signal?.throwIfAborted();
  const name = new URL(url).pathname.slice(1), from = Number(/bytes=(\d+)-/.exec(o.headers?.range ?? "")?.[1] ?? 0); hits.push([name, from]);
  return body[name] ? new Response(body[name].subarray(from), { status: from ? 206 : 200 }) : new Response("", { status: 404 });
}, { hits });

// ── 판단 ──
test("준비 판정 ★ 쓸 수 없는 기기를 쓸 수 있다고 하지 않는다", () => {
  const mac = { platform: "darwin", arch: "arm64", release: "25.2.0", freeDiskMb: 50_000 }, win = { ...mac, platform: "win32", arch: "x64", release: "10.0.26200" }, ok = { state: "ready", memoryMb: 16_384 };
  const row = (raw, o) => { const r = readinessOf(raw, o); return r.reason ?? r.state; };
  assert.equal(row(ok, mac), "ready"); assert.equal(row(ok, win), "ready");
  assert.equal(row(ok, { ...mac, arch: "x64" }), "mac-intel"); assert.equal(row(ok, { ...mac, release: "21.6.0" }), "macos-too-old");
  assert.equal(row(ok, { ...mac, platform: "linux" }), "virtualization-unavailable");
  assert.equal(row(null, win), "virtualization-unavailable", "실행기가 답하지 못했다");
  assert.equal(row({ ...ok, state: "이상한 값" }, win), "virtualization-unavailable");
  assert.equal(row({ state: "unsupported", reason: "firmware-virtualization-off", memoryMb: 16_384 }, win), "firmware-virtualization-off");
  assert.equal(row({ ...ok, memoryMb: 6000 }, win), "memory-low"); assert.equal(row({ ...ok, memoryMb: 8100 }, win), "ready");
  assert.equal(row(ok, { ...mac, freeDiskMb: 11_999 }), "disk-low"); assert.equal(row(ok, { ...mac, freeDiskMb: undefined }), "ready", "이미 받아 둔 기기는 여유 공간을 다시 따지지 않는다");
  assert.deepEqual(readinessOf({ ...ok, state: "needs-consent" }, win), { state: "needs-consent", reason: "platform-off" });
  assert.deepEqual(readinessOf({ ...ok, state: "needs-reboot" }, win), { state: "needs-reboot", reason: null });
  assert.equal(row({ state: "needs-consent", memoryMb: 4000 }, win), "memory-low", "쓸 수 없는 기기에 승인부터 받지 않는다");
});
test("크기 — 메모리는 절반, 32GB까지. 8GB 컴퓨터는 3GB", () => {
  const s = (cpus, gb, chosen) => { const r = guestSize({ cpus, memoryMb: gb * 1024 }, chosen); return [r.cpus, r.memoryMb, r.sessionCpus]; };
  assert.deepEqual(s(8, 8), [6, 3072, 4]); assert.deepEqual(s(4, 16), [4, 8192, 4]); assert.deepEqual(s(22, 32), [20, 16384, 4]); assert.deepEqual(s(64, 128), [32, 32768, 4]); assert.deepEqual(s(2, 8), [2, 3072, 2]);
  assert.deepEqual([12, 15.7, 18, 24, 64].map((gb) => s(8, gb)[1] / 1024), [6, 8, 9, 12, 32], "윈도우는 16GB 컴퓨터를 16GB 보다 조금 작게 답한다");
  assert.deepEqual([12, 7, "12", undefined].map((gb) => s(8, 16, gb)[1] / 1024), [12, 8, 8, 8], "고를 수 없는 값은 쓰지 않는다");
});
test("고를 수 있는 메모리 — 이 컴퓨터의 4분의 3까지, 보통 값은 언제나 있다", () => {
  const at = (gb) => { const m = guestMemory(gb * 1024); return [m.usual, ...m.choices]; };
  assert.deepEqual([8, 15.7, 16, 32, 128].map(at), [[3, 3, 4, 5, 6], [8, 4, 6, 8, 10, 12], [8, 4, 6, 8, 10, 12], [16, 8, 12, 16, 20, 24], [32, 32, 48, 64, 80, 96]]);
  for (let gb = 6.9; gb < 200; gb += 0.3) { const [usual, ...choices] = at(gb); assert.ok(choices.includes(usual) && choices[0] >= 3 && choices.at(-1) <= Math.max(3, gb * 0.75 + 0.5), String(gb)); }
  const down = []; for (let mb = 16384; mb; mb = smallerMemory(mb)) down.push(mb / 1024); assert.deepEqual(down, [16, 12, 9, 6, 4, 3]);
});
test("폴더 이름 — 겹치지 않고, 세션 안에서 위로 나가는 이름이 되지 않는다", () => {
  assert.equal(folderName("/Users/a/일/보고서"), "보고서"); assert.equal(folderName("D:\\거래처\\", ["거래처"]), "거래처 (2)"); assert.equal(folderName("/a/보고서", ["보고서", "보고서 (2)"]), "보고서 (3)");
  for (const p of ["/", "..", "/x/..", "C:\\", "/x/."]) assert.doesNotMatch(folderName(p), /^\.|[\\/]/, p);
  assert.equal(folderName("/x/보고서"), "보고서", "맥의 풀어쓴 한글을 모아쓴 이름으로");
});
test("유휴 — 세션이 하나라도 있으면 끄지 않는다", () => {
  assert.equal(shouldStop({ sandboxes: 0, busySince: 0, now: 600_000 }), true); assert.equal(shouldStop({ sandboxes: 0, busySince: 0, now: 599_999 }), false);
  assert.equal(shouldStop({ sandboxes: 1, busySince: 0, now: 9e9 }), false); assert.equal(shouldStop({ sandboxes: undefined, busySince: 0, now: 9e9 }), false, "세션 수를 모르면 끄지 않는다");
});
test("명세 ★ 이 기기 것이 아니거나 꼴이 틀리면 쓰지 않는다", () => {
  assert.equal(release().bytes, BODY.vmlinuz.length + 300_000); assert.equal(readRelease(releaseOf(), "darwin-arm64"), null); assert.equal(readRelease(null, KEY), null);
  const bad = (f) => { const r = structuredClone(releaseOf()); f(r, r.platforms[KEY]); return readRelease(r, KEY); };
  for (const f of [(r) => { r.base = "http://files.test/"; }, (r) => { r.base = "https://files.test/x"; }, (r) => { r.version = "../x"; }, (_, p) => { p.files[0].name = "../vmlinuz"; }, (_, p) => { p.files[0].sha256 = "0"; }, (_, p) => { p.files[0].size = 0; }, (_, p) => { p.files = []; }, (_, p) => { p.session = "latest"; }, (_, p) => { p.files[0].unpack = "../qemu"; }]) assert.equal(bad(f), null, String(f));
});
test("계정마다 자리가 다르다 — 같은 서버의 다른 사람도, 같은 사람의 다른 서버도", () => {
  assert.equal(accountKey("https://a.test/ui/", "kim"), accountKey("https://a.test", "kim"));
  assert.equal(new Set([accountKey("https://a.test", "kim"), accountKey("https://a.test", "lee"), accountKey("https://b.test", "kim")]).size, 3);
});

// ── 받기 ──
test("받기 ★ 끊긴 자리부터 이어받고, 다 맞은 다음에만 완성본이 된다", async () => {
  const dir = tmp(), r = release(), s = server(); let cut = true;
  const flaky = async (url, o) => { const res = await s(url, o); if (!url.endsWith("system.squashfs") || !cut) return res; cut = false; const b = Buffer.from(await res.arrayBuffer()).subarray(0, 100_000); return new Response(new ReadableStream({ start(c) { c.enqueue(b); c.close(); } }), { status: res.status }); };
  await ensureRelease({ dir, release: r, request: flaky });
  assert.deepEqual(s.hits, [["vmlinuz", 0], ["system.squashfs", 0], ["system.squashfs", 100_000]]);
  assert.equal(sha(readFileSync(join(dir, r.version, "system.squashfs"))), sha(BODY["system.squashfs"])); assert.equal((await haveRelease(dir, r.version)).version, r.version);
  s.hits.length = 0; await ensureRelease({ dir, release: r, request: s }); assert.deepEqual(s.hits, [], "받아 둔 판을 또 받는다");
});
test("받기 ★ 해시가 다른 파일은 쓰지 않는다 · 없는 파일은 되풀이하지 않는다", async () => {
  const dir = tmp(), r = release(), wrong = server({ ...BODY, vmlinuz: Buffer.from("커넬") });
  await assert.rejects(ensureRelease({ dir, release: r, request: wrong }), /checksum/);
  assert.equal(existsSync(join(dir, r.version, "vmlinuz")), false); assert.equal(await haveRelease(dir, r.version), null);
  const none = server({}); await assert.rejects(ensureRelease({ dir, release: r, request: none }), /404/); assert.equal(none.hits.length, 1);
});
test("받기 — 명세보다 긴 답은 끊는다 · 멈추라면 멈춘다", async () => {
  const dir = tmp(), r = release(), stop = new AbortController(); stop.abort(Error("stopped"));
  await assert.rejects(ensureRelease({ dir, release: r, request: server(), signal: stop.signal }), /stopped/);
  //  끝없이 보내는 서버: 명세의 크기를 넘는 순간 읽기를 그만둔다. 한 번 더 해 보고 같으면 포기하고, 받던 조각도 남기지 않는다
  let asked = 0, sent = 0; const endless = async () => { asked++; return new Response(new ReadableStream({ pull(c) { if (sent > 50_000_000) return c.close(); sent += 65536; c.enqueue(new Uint8Array(65536)); } })); };
  await assert.rejects(ensureRelease({ dir, release: r, request: endless }), /oversized/);
  assert.equal(asked, 2); assert.ok(sent < 5_000_000, `${sent}바이트를 읽었다`); assert.deepEqual(readdirSync(join(dir, r.version)), []);
});
test("의심 — 켜지지 않은 판은 상한 파일만 다시 받는다", async () => {
  const dir = tmp(), r = release(), s = server(); await ensureRelease({ dir, release: r, request: s });
  const f = join(dir, r.version, "system.squashfs"), b = readFileSync(f); b[1000] ^= 1; writeFileSync(f, b);
  await doubtRelease(dir, r); assert.equal(await haveRelease(dir, r.version), null);
  s.hits.length = 0; await ensureRelease({ dir, release: r, request: s }); assert.deepEqual(s.hits, [["system.squashfs", 0]]);
});
test("데이터 디스크 — 이미 있으면 건드리지 않는다 · 빈 디스크는 자리를 차지하지 않는다", async () => {
  const dir = tmp(), f = join(dir, "a.img");
  if (process.platform !== "win32") { assert.equal(await ensureDisk(f, "darwin", 1), true); assert.equal((await stat(f)).size, 2 ** 30); assert.ok((await stat(f)).blocks * 512 < 2 ** 20); }
  writeFileSync(f, "사람의 파일"); assert.equal(await ensureDisk(f, "darwin", 1), false); assert.equal(readFileSync(f, "utf8"), "사람의 파일");
  const q = join(dir, "a.qcow2"); await ensureDisk(q, "win32", 64); const h = readFileSync(q); assert.equal(h.readUInt32BE(0), 0x514649fb); assert.equal(h.readUInt32BE(4), 3); assert.equal(h.readBigUInt64BE(24), 64n * 2n ** 30n); assert.ok(h.length < 2 ** 20);
});

// ── 제어 ──
/**
 * 가짜 실행기. boot(n) 이 false 면 준비되지 못하고 끝난다. log 에 받은 줄이 순서대로 쌓인다.
 *  진짜와 같이, 앱이 떠나면(표준 입력이 닫히면) linger 를 준 가상 머신은 켜진 채 다음 앱(attach)을 기다리고 아니면 끈다. m.stays 가 false 면 기다리지 못하는 실행기다.
 */
const HOST = { state: "ready", cpus: 8, memoryMb: 16_384 };
function machine({ boot = () => true, readiness = HOST, folder = (p) => ({ ok: true, identity: `id:${p}` }) } = {}) {
  const m = { log: [], vms: [], specs: [], warmed: [], sandboxes: 0, boots: 0, shareFails: new Set(), guestFails: new Set() };
  m.run = (_file, args) => {
    const c = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => c.stop(null) });
    let open = true; c.stop = (code) => { if (!open) return; open = false; m.vms = m.vms.filter((v) => v !== c); if (c.to && c.to !== c) c.to.stop(0); c.queue?.stop(0); c.stdout.end(); c.emit("exit", code); c.emit("close", code); };
    c.say = (o) => open && c.stdout.write(JSON.stringify(o) + "\n"); c.to = c; const say = (o) => c.to?.say(o); let buf = "";
    const lines = (from, each) => { let b = ""; from.stdin.on("data", (d) => { b += d; for (let i; (i = b.indexOf("\n")) >= 0;) { const q = JSON.parse(b.slice(0, i)); b = b.slice(i + 1); each(q); } }); };
    if (args[0] === "attach") {
      const vm = m.vms.find((v) => !v.to && !v.told); if (!vm) { setImmediate(() => c.stop(1)); return c; }
      m.log.push(["다시 붙음"]); vm.to = c; if (m.silent) { let held = ""; c.stdin.on("data", (d) => { held += d; }); vm.to = null; vm.queue = c; m.answer = () => { m.silent = false; vm.queue = null; c.stdin.removeAllListeners("data"); vm.to = c; lines(c, vm.step); for (const l of held.split("\n").filter(Boolean)) vm.step(JSON.parse(l)); }; return c; } lines(c, vm.step); const kill = c.stop; c.stop = (code) => { if (vm.to === c) vm.left(); kill(code); }; c.stdin.on("end", () => c.stop(0)); return c;
    }
    if (args[0]) {   // 한 번 묻고 끝나는 명령
      c.stdin.on("data", (d) => { buf += d; });
      c.stdin.on("end", () => { if (args[0] === "warm") { m.warmed.push(JSON.parse(buf)); say({ host: { event: "warm", ok: true } }); return setImmediate(() => c.stop(0)); } const host = args[0] === "readiness" ? readiness : args[0] === "folder" ? folder(JSON.parse(buf).path) : { state: m.platform ?? "ready" }; m.log.push([args[0]]); say({ host }); setImmediate(() => c.stop(0)); });
      return c;
    }
    const off = () => { if (c.told) return; c.told = true; m.log.push(["끔"]); setImmediate(() => c.stop(0)); };
    c.left = () => { c.to = null; if (c.told) return; if (c.stays) m.log.push(["떠남"]); else off(); };
    c.stdin.on("end", c.left);
    const step = c.step = (q) => {
      if (q.host === "reclaim") { m.log.push(["반환", q.mb, q.expiresAt]); return; }
      if (q.host === "stop") { if (m.deferStop) m.finishStop = off; else off(); return; }
      if (q.host === "hello") return say({ host: { event: "hello", v: 1, pid: 2 ** 30, spec: c.spec, reclaim: m.reclaim } });   // 있을 수 없는 번호다. 시험이 남의 프로세스를 끄지 않는다
      if (q.kernel) { c.spec = q; c.stays = q.linger > 0 && m.stays !== false; c.kernel = q.kernel; m.specs.push(q); m.onBoot?.(); m.log.push(["켬", q.kernel, q.data]); m.vms.push(c); const why = m.refuse?.(q); if (why) { say({ host: { event: "started", cpus: q.cpus, memoryMb: q.memoryMb } }); say({ host: { event: "stopped", error: why } }); } if (!boot(++m.boots, q) || why) return setImmediate(() => c.stop(1)); say({ host: { event: "started", cpus: q.cpus, memoryMb: q.memoryMb, stays: c.stays, reclaim: m.reclaim } }); return say(m.broken ? { event: "failed", reason: m.broken } : { event: "ready" }); }
      if (q.host === "share") { m.onShare?.(c); m.log.push(["호스트 공유", q.shares.map((s) => s.tag)]); return say({ host: { event: "shared", folders: q.shares.map((s) => (m.shareFails.has(s.path) ? { tag: s.tag, ok: false, reason: "folder-unavailable" } : { tag: s.tag, ok: true, source: `virtiofs:${s.tag}` })) } }); }
      m.log.push([q.op, q.args]);
      if (m.guestFails.has(q.op)) return say({ id: q.id, ok: false, error: "실패" });
      if (m.unknown?.(c.kernel, q.op)) return say({ id: q.id, ok: false, error: "unknown-op" });
      if (q.op === "harness" && m.toolHangs) return;
      if (q.op === "harness" && m.toolFails?.has(q.args.id)) return say({ id: q.id, ok: false, error: "받지 못함" });
      const data = q.op === "status" ? { sandboxes: m.sandboxes, at: Date.now(), harnesses: m.harnesses ?? {}, ...m.status } : q.op === "folders" ? { failed: {} } : q.op === "resume" ? { network: m.wakeNetwork ?? "open" } : {};
      if (q.op === "harness") m.harnesses = { ...m.harnesses, [q.args.id]: q.args.version };
      say({ id: q.id, ok: true, data });
    };
    lines(c, step);
    return c;
  };
  m.ops = () => m.log.map((x) => x[0]); m.take = () => m.log.splice(0);
  return m;
}
const until = async (f, what = String(f), ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (f()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail(`기다려도 오지 않는다: ${what}`); };
/** 일어나지 않아야 할 일을 볼 때, 뒤에서 도는 일이 끝날 틈을 준다. */
const settle = () => new Promise((r) => setTimeout(r, 60));
function guestOn(m, o = {}) {
  const dir = o.dir ?? tmp(), reports = [], calls = []; let at = 1_000_000;
  const g = createGuest({ dir, runner: "/runner", hostMemory: o.hostMemory ?? (() => null), sandbox: o.sandbox, release: o.release === undefined ? release() : o.release, ...HERE, run: m.run, request: o.request ?? server(), deviceName: () => "내 맥", pause: async () => {}, now: () => at, ...(o.diskFree ? { diskFree: o.diskFree } : {}), idleMs: 600_000, addresses: () => m.addresses ?? ["192.168.0.7"], onChange: o.onChange, onFirstReady: o.onFirstReady, onRestart: o.onRestart, edition: o.edition, log: (x) => { (m.said ??= []).push(x); },
    api: async (method, path, body) => { if (o.slowReport && path.endsWith("/guest") && body?.state === "off") await new Promise((r) => setTimeout(r, o.slowReport)); calls.push([method, path, body]); const e = o.fail?.(method, path, body); if (e) throw e instanceof Error ? e : Object.assign(Error("서버"), { status: e }); if (path === "/api/ui/nodes/guest") return { node: `guest-${calls.length}`.replace(/\d+$/, "1"), token: "비밀", member: "kim", workspace: { id: "w", slug: "acme" } }; if (path.endsWith("/guest")) { reports.push(`${body.state}${body.reason ? `/${body.reason}` : ""}`); return { ok: true, ...(o.online ? { online: o.online(reports.length) } : {}) }; } return {}; } });
  return { g, dir, reports, calls, now: () => at, pass: (ms) => { at += ms; }, settings: () => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) };
}
const KIM = { gateway: "https://acme.test", member: "kim" }, LEE = { gateway: "https://acme.test", member: "lee" };
async function ready(m, o) { const x = guestOn(m, o); await x.g.setAccount(KIM); assert.equal(await x.g.enable(o?.harnesses ?? []), true, (m.said ?? []).join("\n")); m.take(); return x; }

// #7024. 같은 실행기를 켰다 끄면서 실제로 보낸 크기와 살아 있는 가상 머신 수를 본다.
test("메모리 부족 — 오래 걸린 준비가 끝난 뒤부터 첫 작업을 기다린다", async () => {
  const m = machine(), x = guestOn(m, { hostMemory: () => ({ pressure: true }) });
  m.onShare = () => { m.onShare = null; x.pass(70_000); };
  await x.g.setAccount(KIM); await x.g.enable();
  assert.equal(m.onShare, null);
  await x.g.tick();
  assert.equal(m.vms.length, 1);
  await x.g.quit();
});
test("메모리 부족 — 자동 축소와 다음 실행에 적용할 변경을 구별하고 업데이트 때도 이어받는다", async () => {
  const m = machine(), x = await ready(m, { hostMemory: () => ({ pressure: true }) });
  assert.equal(x.g.state().memory.reduced, true);
  m.sandboxes = 1; await x.g.tick();
  assert.equal(x.g.leave(), true); await until(() => m.ops().includes("떠남"));
  const y = guestOn(m, { dir: x.dir });
  assert.equal(await y.g.adopt(), true);
  assert.equal(y.g.state().memory.reduced, true);
  await y.g.setMemory(6);
  assert.equal(y.g.state().memory.reduced, false);
  await y.g.quit();
});
test("메모리 부족 — 이번에만 작게 켜고, 마지막 작업이 끝나면 회수한다", async () => {
  const m = machine(); let pressure = true;
  const x = await ready(m, { hostMemory: () => ({ pressure }) });
  assert.deepEqual([m.specs[0].memoryMb, x.g.state().size.memoryMb, x.g.state().memory.gb], [4096, 4096, 8]);
  m.sandboxes = 1; x.pass(610_000); await x.g.tick();
  assert.equal(m.vms.length, 1);
  m.sandboxes = 0; await x.g.tick();
  assert.deepEqual([m.vms.length, x.g.state().state], [0, "idle"]);
  pressure = false; await x.g.wake();
  assert.equal(m.specs[1].memoryMb, 8192);
  await x.g.quit();
});
test("메모리 부족 — 윈도우의 여유와 최소 크기, 명시한 크기, 측정 실패", async () => {
  for (const [hostMemory, mb] of [
    [() => ({ pressure: false, availableMb: 6144 }), 4096],
    [() => ({ pressure: true, availableMb: 0 }), 3072],
    [() => null, 8192],
    [async () => { throw Error("확인 실패"); }, 8192],
  ]) {
    const m = machine(), x = await ready(m, { hostMemory });
    assert.equal(m.specs[0].memoryMb, mb);
    await x.g.setMemory(6); await x.g.wake();
    assert.equal(m.specs.at(-1).memoryMb, 6144);
    await x.g.quit();
  }
});
test("메모리 부족 — 깨운 뒤 첫 작업을 열 시간은 기다리고 종료 중에 부르면 다시 켠다", async () => {
  const m = machine(), x = await ready(m, { hostMemory: () => ({ pressure: true }) });
  x.pass(59_999); await x.g.tick(); assert.equal(m.vms.length, 1);
  await x.g.wake(); x.pass(59_999); await x.g.tick(); assert.equal(m.vms.length, 1);
  x.pass(1); m.deferStop = true;
  const stopping = x.g.tick(); await until(() => !!m.finishStop, "종료 요청", 1500);
  const next = x.g.wake();
  await settle(); assert.equal(m.boots, 1);
  m.deferStop = false; m.finishStop(); await stopping;
  assert.equal(await next, true);
  assert.deepEqual([m.boots, m.vms.length, x.g.state().state], [2, 1, "ready"]);
  await x.g.quit();
});
test("메모리 부족 — 종료를 기다리던 깨움은 절전과 계정 전환을 넘지 않는다", async () => {
  for (const change of ["절전", "계정 전환"]) {
    const m = machine(), x = await ready(m, { hostMemory: () => ({ pressure: true }) });
    if (change === "계정 전환") {
      await x.g.setAccount(LEE); assert.equal(await x.g.enable([]), true);
      await x.g.setAccount(KIM); assert.equal(await x.g.wake(), true);
    }
    const boots = m.boots;
    x.pass(60_000); m.deferStop = true;
    const stopping = x.g.tick(); await until(() => !!m.finishStop, "종료 요청", 1500);
    const next = x.g.wake();
    if (change === "절전") await x.g.suspend();
    else await x.g.setAccount(LEE);
    m.deferStop = false; m.finishStop();
    await stopping;
    assert.equal(await next, false, change);
    assert.equal(m.boots, boots);
    if (change === "절전") assert.equal(x.reports.at(-1), "off/sleeping");
    await x.g.quit();
  }
});

test("메모리 부족 — 회수 직전 작업·설치·깨움·잠자기·미확인 상태를 보호한다", async () => {
  for (const change of ["작업", "설치", "깨움", "절전", "수 미상", "조회 실패"]) {
    const m = machine(); let during;
    const x = await ready(m, { hostMemory: async () => { await during?.(); return { pressure: true }; } });
    x.pass(61_000); let checked = false;
    during = async () => {
      checked = true;
      if (change === "작업") m.sandboxes = 1;
      if (change === "설치") { m.toolHangs = true; void x.g.installHarness("claude").catch(() => {}); }
      if (change === "깨움") await x.g.wake();
      if (change === "절전") await x.g.suspend();
      if (change === "수 미상") m.status = { sandboxes: undefined };
      if (change === "조회 실패") m.guestFails.add("status");
    };
    await x.g.tick();
    assert.ok(checked, change);
    assert.equal(m.vms.length, 1, change);
    await x.g.quit();
  }
});

test("디스크가 모자라면 준비하지 않는다 · 이미 받아 두었으면 쓴다 · 재지 못하면 막지 않는다", async () => {
  const says = async (mb, dir) => { const { g } = guestOn(machine(), { dir, diskFree: async () => mb }); await g.setAccount(KIM); return [g.state().state, g.state().reason]; };
  assert.deepEqual(await says(11_999), ["unsupported", "disk-low"]); for (const mb of [12_000, undefined]) assert.deepEqual(await says(mb), ["needs-consent", "not-enabled"]);
  const x = await ready(machine()); await x.g.quit(); assert.equal((await says(100, x.dir))[0], "idle");
});
test("서버가 이 컴퓨터 안에만 있으면 ★ 받기 전에 쓸 수 없다고 한다", async () => {
  const at = async (gateway) => { const s = server(), m = machine(), { g } = guestOn(m, { request: s }); await g.setAccount({ gateway, member: "kim" }); const first = [g.state().state, g.state().reason]; if (first[0] === "unsupported") { assert.equal(await g.enable(), false); assert.match(g.state().text, /이 컴퓨터에서 돌고/); } assert.deepEqual(s.hits, []); assert.equal(m.boots, 0); return first; };
  for (const g of ["http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080", "http://a.localhost"]) assert.deepEqual(await at(g), ["unsupported", "server-here"], g);
  for (const g of ["https://localhost.example.com", "http://192.168.0.7:8080", "https://lively.corp.internal"]) assert.deepEqual(await at(g), ["needs-consent", "not-enabled"], g);
});
test("꺼 둔 것은 ★ 로그아웃하거나 워크스페이스를 옮겨도 꺼 둔 것으로 남는다 · 켜 둔 것은 로그아웃을 알린다", async () => {
  const last = (x) => x.calls.filter((c) => /\/guest$/.test(c[1]) && c[1] !== "/api/ui/nodes/guest").at(-1)[2];
  const a = await ready(machine()); await a.g.disable(); await a.g.setAccount(null, { force: true }); assert.deepEqual([last(a).state, last(a).reason], ["off", "disabled"]);
  const b = await ready(machine()); await b.g.setAccount(null, { force: true }); assert.deepEqual([last(b).state, last(b).reason], ["off", "signed-out"]);
});
test("«나중에» 는 이 컴퓨터가 기억한다 ★ 다른 워크스페이스에서도 같다 · 지운 사람에게도 바로 다시 묻지 않는다", async () => {
  const { g, dir } = guestOn(machine()); await g.setAccount(KIM); assert.equal(g.state().laterAt, null); g.later(); assert.equal(g.state().laterAt, 1_000_000);
  await g.setAccount({ gateway: "https://other.test", member: "kim2" }); assert.equal(g.state().laterAt, 1_000_000); await g.quit();
  const again = guestOn(machine(), { dir }); await again.g.setAccount(KIM); assert.equal(again.g.state().laterAt, 1_000_000, "앱을 다시 켜면 잊는다");
  const x = await ready(machine()); assert.equal(x.g.state().laterAt, null); await x.g.remove(); assert.deepEqual([x.g.state().state, x.g.state().laterAt], ["needs-consent", 1_000_000]);
});
test("허락하기 전에는 받지도 켜지도 않는다", async () => {
  const m = machine(), s = server(), { g, calls } = guestOn(m, { request: s }); await g.setAccount(KIM); await g.tick(); assert.equal(await g.wake(), false);
  assert.deepEqual([g.state().state, g.state().reason], ["needs-consent", "not-enabled"]); assert.equal(m.boots, 0); assert.deepEqual(s.hits, []); assert.deepEqual(calls, []);
});
test("준비 ★ 설정이 끝난 다음에만 준비됐다고 알린다 · 토큰은 파일에 남기지 않는다", async () => {
  const m = machine(), x = guestOn(m); await x.g.setAccount(KIM); assert.equal(await x.g.enable(["claude"]), true);
  const ops = m.ops(); assert.ok(ops.indexOf("켬") < ops.indexOf("clock") && ops.indexOf("clock") < ops.indexOf("configure"), ops.join());
  assert.equal(x.reports.at(-1), "ready"); assert.ok(x.reports.slice(0, -1).every((r) => r.startsWith("preparing")), x.reports.join());
  assert.ok(!readFileSync(join(x.dir, "settings.json"), "utf8").includes("비밀")); assert.ok(!JSON.stringify(x.g.state()).includes(x.dir), "화면에 파일 경로를 준다"); assert.equal(x.g.state().notices, "https://files.test/NOTICES.txt");
  await until(() => m.ops().includes("harness")); const c = m.log.find((l) => l[0] === "configure")[1]; assert.deepEqual([c.member, c.gateway, c.lan, c.image], ["kim", KIM.gateway, false, "0c400d28"]);
});
test("설정에 실패하면 준비됐다고 하지 않고 끈다 · 다시 시도하면 된다", async () => {
  const m = machine(), x = guestOn(m); await x.g.setAccount(KIM); m.guestFails.add("configure"); assert.equal(await x.g.enable(), false);
  assert.deepEqual([x.g.state().state, x.g.state().reason], ["off", "start-failed"]); assert.equal(m.vms.length, 0); assert.ok(!x.reports.includes("ready"));
  m.guestFails.clear(); assert.equal(await x.g.enable(), true); assert.equal(x.g.state().state, "ready");
});
test("내려받지 못하면 까닭을 말하고, 다시 시도하면 이어간다", async () => {
  const m = machine(); let up = false; const s = server(), x = guestOn(m, { request: (u, o) => up ? s(u, o) : Promise.resolve(new Response("", { status: 403 })) });
  await x.g.setAccount(KIM); assert.equal(await x.g.enable(), false); assert.equal(x.g.state().reason, "download-failed"); assert.equal(m.boots, 0);
  up = true; assert.equal(await x.g.enable(), true);
});
test("네트워크가 늦게 붙어도 ★ 사람이 누르지 않아도 이어간다 · 간격을 늘리며 다시 한다 · 껐으면 하지 않는다", async () => {
  const m = machine(); let up = false; const x = guestOn(m, { fail: (_m, path) => (!up && path === "/api/ui/nodes/guest" ? 503 : 0) });
  await x.g.setAccount(KIM); assert.equal(await x.g.enable(), false); assert.deepEqual([x.g.state().state, x.g.state().reason], ["off", "server-unreachable"]); assert.match(x.g.state().text, /네트워크/);
  const asked = () => x.calls.filter((c) => c[1] === "/api/ui/nodes/guest").length; assert.equal(asked(), 1);
  x.pass(29_000); await x.g.tick(); await settle(); assert.equal(asked(), 1, "바로 되풀이한다"); x.pass(1000); await x.g.tick(); await until(() => asked() === 2 && x.g.state().state === "off");
  x.pass(30_000); await x.g.tick(); await settle(); assert.equal(asked(), 2, "간격이 늘지 않는다");
  up = true; x.pass(30_000); await x.g.tick(); await until(() => x.g.state().state === "ready");
  const y = guestOn(machine(), { fail: (_m, path) => (path === "/api/ui/nodes/guest" ? 503 : 0) }); await y.g.setAccount(KIM); await y.g.enable(); await y.g.disable(); y.pass(3_600_000); await y.g.tick(); await settle(); assert.equal(y.g.state().reason, "disabled"); assert.equal(y.calls.filter((c) => c[1] === "/api/ui/nodes/guest").length, 1);
});
test("서버에 붙은 것을 확인한 뒤에만 ★ 준비됐다고 한다 · 끝내 붙지 않으면 끄고 까닭을 말한다", async () => {
  const m = machine(); let live = false, asked = 0; const x = guestOn(m, { online: () => { if (++asked > 5) live = true; return live; } }); await x.g.setAccount(KIM); assert.equal(await x.g.enable(), true);
  assert.ok(asked > 5); assert.equal(x.reports.indexOf("ready"), x.reports.length - 1, "붙기 전에 준비됐다고 했다"); assert.ok(m.ops().indexOf("configure") >= 0);
  const n = machine(), y = guestOn(n, { online: () => false }); await y.g.setAccount(KIM); assert.equal(await y.g.enable(), false);
  assert.deepEqual([y.g.state().state, y.g.state().reason], ["off", "server-unreachable"]); assert.ok(!y.reports.includes("ready")); assert.equal(n.vms.length, 0, "켜 둔 채로 남았다");
});
test("게스트가 뜬 뒤 서버에 묻는 말이 잠깐 막혀도 ★ 멀쩡한 게스트를 끄지 않고 다시 묻는다 · 거절이면 되풀이하지 않는다", async () => {
  for (const [why, times] of [["The operation was aborted due to timeout", 3], [503, 2]]) {
    const m = machine(); let left = times; const x = guestOn(m, { fail: (_m, path) => (path.endsWith("/guest") && path !== "/api/ui/nodes/guest" && m.boots && left > 0 ? (left--, typeof why === "number" ? why : Error(why)) : 0) });
    await x.g.setAccount(KIM); assert.equal(await x.g.enable(), true, String(why)); assert.equal(left, 0); assert.equal(m.boots, 1, "게스트를 껐다 다시 켰다"); assert.ok(!m.ops().includes("끔")); assert.equal(x.reports.at(-1), "ready");
  }
  const n = machine(); let asked = 0; const y = guestOn(n, { fail: (_m, path) => (path.endsWith("/guest") && path !== "/api/ui/nodes/guest" && n.boots ? (asked++, 404) : 0) }); await y.g.setAccount(KIM); assert.equal(await y.g.enable(), false); assert.ok(asked <= 3, `거절인데 ${asked}번 물었다`); assert.equal(n.vms.length, 0);
});
test("켜지 못한 까닭 — 받기 · 서버 · 그 밖을 가른다", () => {
  assert.equal(failureOf(Object.assign(Error("fetch failed"), { at: "download" })), "download-failed"); for (const e of ["agent-unavailable", "agent-offline", "no-network", "fetch failed"]) assert.equal(failureOf(Error(e)), "server-unreachable", e); assert.equal(failureOf(Object.assign(Error("점검 중입니다"), { status: 503 })), "server-unreachable");
  for (const e of ["start: no-ready", "실패"]) assert.equal(failureOf(Error(e)), "start-failed", e); assert.equal(failureOf(Object.assign(Error("거절"), { status: 409 })), "start-failed"); assert.deepEqual([0, 1, 2, 9].map(retryDelay), [30_000, 60_000, 120_000, 600_000]);
});
test("재시작을 기다리는 동안 미리 받는다 ★ 승인만 남았을 때는 받지 않는다 · 다시 시작한 뒤 이어서 켜고 한 번만 알린다", async () => {
  const s = server(), dir = tmp(), wait = (state) => guestOn(machine({ readiness: { ...HOST, state } }), { dir, request: s });
  const a = wait("needs-consent"); await a.g.setAccount(KIM); await a.g.enable(); await a.g.tick(); await settle(); assert.equal(a.g.state().reason, "platform-off"); assert.deepEqual(s.hits, []); await a.g.quit();
  const b = wait("needs-reboot"); await b.g.setAccount(KIM); await until(() => existsSync(join(dir, "files", "2026.1-1", "release.json"))); assert.equal(b.g.state().state, "needs-reboot"); await b.g.quit(); s.hits.length = 0;
  let told = 0; const m = machine(), c = guestOn(m, { dir, request: s, onFirstReady: () => { told++; } }); await c.g.setAccount(KIM); await until(() => c.g.state().state === "ready", "다시 시작한 뒤 스스로 켜지 않는다"); assert.deepEqual(s.hits, [], "받아 둔 것을 또 받는다"); assert.equal(told, 1);
  c.pass(600_000); await c.g.tick(); await c.g.wake(); assert.equal(told, 1, "켤 때마다 알린다");
});
test("메모리를 다 잡지 못하면 ★ 줄여서 켠다 · 다른 까닭이면 줄이지 않는다 · 다음에는 다시 제 크기로 켠다", async () => {
  const m = machine(), tried = () => m.specs.splice(0).map((q) => q.memoryMb / 1024); let left = 6; m.refuse = (q) => (q.memoryMb > left * 1024 ? `exit status 1 C:\\guest\\files\\qemu\\LivelySandbox.exe: Cannot set up ${q.memoryMb / 1024} GiB of guest memory 'pc.ram'` : "");   // Windows Server 2022의 QEMU 11.2가 실제로 한 말이다
  const x = guestOn(m); await x.g.setAccount(KIM); assert.equal(await x.g.enable(), true); assert.deepEqual(tried(), [8, 6]); assert.deepEqual([x.g.state().size.memoryMb, x.g.state().memory.gb], [6144, 8], "지금 켜진 크기와 고른 크기를 따로 말한다");
  await x.g.disable(); left = 1; assert.equal(await x.g.enable(), false); assert.deepEqual([...new Set(tried())], [8, 6, 4, 3]); assert.equal(x.g.state().reason, "start-failed"); left = 8; assert.equal(await x.g.enable(), true); assert.deepEqual(tried(), [8]);
  const n = machine({ boot: (i) => i > 2 }), y = guestOn(n); await y.g.setAccount(KIM); assert.equal(await y.g.enable(), true); assert.deepEqual(n.specs.map((q) => q.memoryMb), [8192, 8192, 8192]);
});
test("메모리 고르기 ★ 도는 작업을 멈추지 않는다. 다음에 켤 때 바뀌고, 사람이 지금 바꾸겠다고 하면 다시 켠다 · 작업이 없으면 바로 끄고 쉰다 · 앱을 다시 켜도 남는다", async () => {
  const m = machine(), x = await ready(m), size = () => m.specs.at(-1).memoryMb / 1024, said = () => { const s = x.g.state(); return [s.size.memoryMb / 1024, s.memory.gb]; };
  assert.equal(size(), 8); m.boots = 0; m.sandboxes = 1; await x.g.tick(); await x.g.setMemory(12); assert.deepEqual([m.boots, m.vms.length, ...said()], [0, 1, 8, 12]);
  await x.g.setMemory(12, true); await until(() => x.g.state().state === "ready"); assert.deepEqual([m.boots, size(), ...said()], [1, 12, 12, 12]);
  m.sandboxes = 0; await x.g.setMemory(4); assert.deepEqual([x.g.state().state, m.vms.length, ...said()], ["idle", 0, 4, 4]); assert.equal(await x.g.wake(), true); assert.equal(size(), 4);
  for (const bad of [7, 64, "8", null]) await x.g.setMemory(bad); assert.equal(x.settings().memoryGb, 4); m.status = { sandboxes: undefined }; await x.g.setMemory(6); assert.equal(m.vms.length, 1, "작업 수를 모르면 끄지 않는다"); m.status = {};
  await x.g.quit(); const y = guestOn(m, { dir: x.dir }); await y.g.setAccount(LEE); await y.g.enable(); assert.equal(size(), 6, "이 컴퓨터의 다른 계정도 같다"); await y.g.setMemory(8); assert.equal("memoryGb" in y.settings(), false, "보통 값이면 적어 두지 않는다");
});
test("앞서 끈 게스트가 디스크를 놓지 않았으면 조금 뒤에 다시 켠다", async () => {
  const m = machine({ boot: (n) => n > 2 }), x = guestOn(m); await x.g.setAccount(KIM); assert.equal(await x.g.enable(), true); assert.equal(m.boots, 3); assert.equal(m.vms.length, 1);
});
test("새 판 ★ 있던 판으로 바로 켜고 뒤에서 받는다 · 다음에는 새 판 · 그다음 옛 판을 지운다", async () => {
  const m = machine(), a = await ready(m); await a.g.quit(); const dir = a.dir, next = { ...BODY, vmlinuz: Buffer.from("새 커널") };
  const b = guestOn(m, { dir, release: release("2026.2-1", next), request: server(next) }); await b.g.setAccount(KIM); assert.equal(b.g.state().state, "idle"); m.take();
  await until(() => existsSync(join(dir, "files", "2026.2-1", "release.json"))); assert.equal(await b.g.wake(), true); assert.match(m.log.find((l) => l[0] === "켬")[1], /2026\.2-1/);
  await until(() => !existsSync(join(dir, "files", "2026.1-1")));
});
test("새 판이 켜지지 않으면 ★ 전에 켜지던 판으로 돌아가고 되풀이해 받지 않는다 · 사람이 다시 시도하면 다시 해 본다", async () => {
  let broken = true; const m = machine({ boot: (_, q) => !(broken && q.kernel.includes("2026.2-1")) }), a = await ready(m); await a.g.quit();
  const next = { ...BODY, vmlinuz: Buffer.from("새 커널") }, s = server(next), b = guestOn(m, { dir: a.dir, release: release("2026.2-1", next), request: s });
  await b.g.setAccount(KIM); await until(() => existsSync(join(a.dir, "files", "2026.2-1", "release.json"))); m.take();
  assert.equal(await b.g.wake(), true); assert.match(m.log.filter((l) => l[0] === "켬").at(-1)[1], /2026\.1-1/); assert.equal(b.settings().bad, "2026.2-1"); assert.equal(b.g.state().state, "ready");
  await b.g.disable(); s.hits.length = 0; broken = false; assert.equal(await b.g.enable(), true); await until(() => existsSync(join(a.dir, "files", "2026.2-1", "release.json"))); assert.equal(b.settings().bad, undefined);
});
test("서버가 잠깐 답하지 않은 것을 ★ 새 판의 잘못으로 세지 않는다 · 옛 판으로 돌아가지 않고 조금 뒤 새 판으로 다시 켠다", async () => {
  const next = { ...BODY, vmlinuz: Buffer.from("새 커널") };
  for (const [why, at] of [["The operation was aborted due to timeout", "/api/ui/nodes/guest"], ["net::ERR_INTERNET_DISCONNECTED", "/api/ui/nodes/guest"], ["fetch failed", "/api/ui/nodes/guest-1/guest"]]) {
    const m = machine(), a = await ready(m); await a.g.quit(); let down = false; const booted = () => m.log.filter((l) => l[0] === "켬").map((l) => /2026\.\d/.exec(l[1])[0]);
    const b = guestOn(m, { dir: a.dir, release: release("2026.2-1", next), request: server(next), fail: (_, path, body) => down && path === at && (at.endsWith("guest-1/guest") ? body.state === "preparing" && m.boots > 1 : true) ? (at.endsWith("guest-1/guest") || (down = false), Error(why)) : 0 });
    await b.g.setAccount(KIM); await until(() => existsSync(join(a.dir, "files", "2026.2-1", "release.json"))); m.take(); down = true;
    assert.equal(await b.g.wake(), false, why); assert.deepEqual([b.g.state().state, b.g.state().reason], ["off", "server-unreachable"], why); assert.ok(!booted().includes("2026.1"), `${why}: 옛 판으로 돌아갔다`); assert.equal(m.vms.length, 0); down = false;
    m.take(); b.pass(31_000); await b.g.tick(); await until(() => b.g.state().state === "ready"); assert.deepEqual(booted(), ["2026.2"], why); assert.equal(b.settings().bad, undefined); assert.equal(b.settings().good, "2026.2-1");
  }
});
test("앱만 먼저 새로워져 있던 판이 새 명령을 모르면 ★ 새 판을 다 받은 다음 그것으로 켠다 · 새 판도 모르면 되풀이하지 않는다", async () => {
  const m = machine(), a = await ready(m); await a.g.quit(); m.take(); const next = { ...BODY, vmlinuz: Buffer.from("새 커널") }, s = server(next); let open; const gate = new Promise((ok) => { open = ok; }), slow = async (u, o) => { await gate; return s(u, o); };
  const booted = () => m.log.filter((l) => l[0] === "켬").map((l) => /2026\.\d/.exec(l[1])[0]); m.unknown = (kernel, op) => kernel.includes("2026.1-1") && op === "configure";
  const b = guestOn(m, { dir: a.dir, release: release("2026.2-1", next), request: slow }); await b.g.setAccount(KIM); const woke = b.g.wake(); await until(() => b.g.state().reason === "download", "새 판을 기다리지 않는다"); assert.deepEqual(booted(), ["2026.1"]); open();
  assert.equal(await woke, true); assert.deepEqual(booted(), ["2026.1", "2026.2"]); assert.equal(b.settings().good, "2026.2-1"); assert.equal(b.settings().bad, undefined); await b.g.disable(); m.take();
  m.unknown = () => true; assert.equal(await b.g.enable(), false); assert.deepEqual(booted(), ["2026.2"]); assert.equal(b.g.state().reason, "start-failed");
});
test("켜지지 않던 판도 ★ 앱이 새로워지면 한 번 더 해 본다 · 앱이 그대로면 다시 받지 않는다", async () => {
  let broken = true; const m = machine({ boot: (_, q) => !(broken && q.kernel.includes("2026.2-1")) }), a = await ready(m); await a.g.quit(); const next = { ...BODY, vmlinuz: Buffer.from("새 커널") }, s = server(next);
  const on = (edition) => guestOn(m, { dir: a.dir, release: release("2026.2-1", next), request: s, edition }), got = () => existsSync(join(a.dir, "files", "2026.2-1", "release.json")), last = () => /2026\.\d/.exec(m.log.filter((l) => l[0] === "켬").at(-1)[1])[0];
  const b = on("1.0"); await b.g.setAccount(KIM); await until(got); assert.equal(await b.g.wake(), true); assert.equal(last(), "2026.1"); await b.g.quit(); s.hits.length = 0; broken = false;
  const c = on("1.0"); await c.g.setAccount(KIM); assert.equal(await c.g.wake(), true); assert.equal(last(), "2026.1"); await settle(); assert.deepEqual(s.hits, [], "켜지지 않던 판을 또 받는다"); await c.g.quit();
  const d = on("1.1"); await d.g.setAccount(KIM); await until(got, "앱이 새로워졌는데 다시 받지 않는다"); assert.equal(await d.g.wake(), true); assert.equal(last(), "2026.2");
});
test("새로 푼 판은 한 번 불러 둔다 ★ 있던 판이면 하지 않는다 · 잘 안 돼도 준비는 된 것이다", async () => {
  const dir = tmp(), called = [], firstRun = async (at) => { called.push(at); throw Error("백신이 막았다"); }, o = { dir, release: release(), request: server(), firstRun }; const at = await ensureRelease(o); assert.deepEqual(called, [at]); assert.ok(await haveRelease(dir, release().version)); await ensureRelease(o); assert.equal(called.length, 1);
});
test("설정 단계에서 실패해도 ★ 쓰던 판으로 돌아간다 · 쓰던 판도 켜지지 않으면 새 판의 잘못으로 적지 않는다", async () => {
  const m = machine(), a = await ready(m); await a.g.quit(); const next = { ...BODY, vmlinuz: Buffer.from("새 커널") }, b = guestOn(m, { dir: a.dir, release: release("2026.2-1", next), request: server(next) });
  await b.g.setAccount(KIM); await until(() => existsSync(join(a.dir, "files", "2026.2-1", "release.json"))); m.take(); m.guestFails.add("configure"); assert.equal(await b.g.wake(), false);
  assert.deepEqual(m.log.filter((l) => l[0] === "켬").map((l) => /2026\.\d/.exec(l[1])[0]), ["2026.2", "2026.1"]); assert.equal(b.settings().bad, undefined); assert.equal(b.settings().good, "2026.1-1"); assert.equal(b.g.state().reason, "start-failed");
});
test("AI 도구 ★ 설치한 다음에만 준비됐다고 한다 · 하나도 받지 못하면 까닭을 말하고 스스로 이어간다 · 다 되면 한 번 알린다", async () => {
  let told = 0; const m = machine(), x = guestOn(m, { onFirstReady: () => told++ }); m.toolFails = new Set(["claude"]); await x.g.setAccount(KIM); assert.equal(await x.g.enable(["claude"]), false);
  assert.deepEqual([x.g.state().state, x.g.state().reason, told], ["off", "download-failed", 0]); assert.ok(!x.reports.includes("ready")); assert.ok(x.reports.includes("preparing/harness")); assert.equal(m.vms.length, 0); assert.equal(x.g.state().harnesses[0].installed, false);
  m.toolFails.clear(); x.pass(30_000); await x.g.tick(); await until(() => x.g.state().state === "ready"); assert.equal(told, 1); assert.equal(x.g.state().harnesses[0].installed, true);
});
test("AI 도구 — 하나라도 있으면 일할 수 있다 · 빠진 것은 켜 둔 채로 간격을 늘리며 다시 받고, 몇 번 안 되면 그만둔다", async () => {
  const m = machine(); m.toolFails = new Set(["codex"]); const x = await ready(m, { harnesses: ["claude", "codex"] }), tried = () => m.take().filter((l) => l[0] === "harness").length; assert.deepEqual(x.g.state().harnesses.map((h) => h.installed), [true, false]);
  await x.g.tick(); await settle(); assert.equal(tried(), 1); await x.g.tick(); await settle(); assert.equal(tried(), 0, "간격 없이 되풀이한다"); let all = 0; for (let i = 0; i < 12; i++) { x.pass(601_000); m.sandboxes = 1; await x.g.tick(); await settle(); all += tried(); } assert.equal(all, 4, "끝없이 되풀이한다");
  m.toolFails.clear(); await x.g.installHarness("codex"); assert.deepEqual(x.g.state().harnesses.map((h) => h.installed), [true, true]);
});
test("새 판을 받으면 ★ 쉬는 동안 도구까지 갖춘다 · 세션을 열 때 AI 가 없는 일이 없다", async () => {
  const m = machine(), a = await ready(m, { harnesses: ["claude"] }); await a.g.quit(); const next = { ...BODY, vmlinuz: Buffer.from("새 커널") }, r2 = releaseOf("2026.2-1", next); r2.platforms[KEY].session = "1c400d28";
  const b = guestOn(m, { dir: a.dir, release: readRelease(r2, KEY), request: server(next) }); m.harnesses = {}; m.take(); await b.g.setAccount(KIM); assert.equal(b.g.state().state, "idle", "쓰던 판은 도구가 있으니 바로 쓸 수 있다"); assert.equal(b.g.state().harnesses[0].installed, true);
  await until(() => b.g.state().state === "ready"); assert.match(m.log.find((l) => l[0] === "켬")[1], /2026\.2-1/); assert.ok(m.ops().includes("harness")); assert.deepEqual(b.settings().accounts[accountKey(KIM.gateway, "kim")].tools, { tag: "1c400d28", ids: ["claude"] });
  m.boots = 0; b.pass(600_000); await b.g.tick(); await settle(); assert.equal(b.g.state().state, "idle"); assert.equal(m.boots, 0, "쉬자마자 다시 켠다");
});
test("답이 없는 게스트 ★ 켜짐으로 두지 않는다 · 도는 작업이 있으면 더 기다린다", async () => {
  const m = machine(), x = await ready(m); m.guestFails.add("status"); await x.g.tick(); await x.g.tick(); assert.equal(x.g.state().state, "ready"); await x.g.tick(); assert.equal(x.g.state().state, "idle"); assert.equal(m.vms.length, 0);
  m.guestFails.clear(); await x.g.wake(); m.sandboxes = 1; await x.g.tick(); m.guestFails.add("status"); for (let i = 0; i < 8; i++) await x.g.tick(); assert.equal(x.g.state().state, "ready"); m.boots = 0; m.guestFails.add("x"); const t = x.g.tick(); await until(() => m.vms.length === 0 || m.boots > 0); m.guestFails.clear(); await t; await until(() => x.g.state().state === "ready"); assert.equal(m.boots, 1, "일하던 게스트를 다시 켜지 않는다");
});
test("관리 프로세스가 다시 떴거나 노드가 서버에서 사라지면 ★ 작업을 두고 설정만 다시 보낸다 · 그래도 돌아오지 못하면 껐다 켠다", async () => {
  let online = true; const m = machine(), x = await ready(m, { online: () => online }); await x.g.addFolder("/a", true); m.sandboxes = 1; m.status = { configured: false }; m.take(); m.boots = 0; await x.g.tick(); m.status = { configured: true };
  assert.ok(m.ops().includes("configure") && m.ops().includes("folders"), m.ops().join()); assert.equal(m.boots, 0); m.take(); await x.g.tick(); assert.ok(!m.ops().includes("configure"));
  online = false; m.take(); for (let i = 0; i < 3; i++) { x.pass(60_000); await x.g.tick(); await settle(); } await x.g.tick(); assert.equal(m.ops().filter((o) => o === "configure").length, 1); assert.equal(m.vms.length, 1);
  m.sandboxes = 0; for (let i = 0; i < 5 && m.vms.length; i++) { x.pass(60_000); await x.g.tick(); await settle(); } assert.equal(m.vms.length, 0); assert.equal(x.g.state().state, "idle");
});
test("깨어난 뒤 통신이 열릴 때까지 준비됐다고 하지 않는다", async () => {
  const m = machine(), x = await ready(m); await x.g.suspend(); m.wakeNetwork = "closed"; await x.g.resume(); assert.equal(x.g.state().state, "preparing"); m.status = { network: "closed" }; await x.g.tick(); assert.equal(x.g.state().state, "preparing"); m.status = { network: "open" }; await x.g.tick(); assert.equal(x.g.state().state, "ready");
});
test("끄기 ★ 허락과 받은 것은 두고 끈다 · 앱을 다시 켜도 꺼진 채 · 서버가 깨우지 못한다 · 다시 켤 수 있다", async () => {
  const m = machine(), x = await ready(m); await x.g.disable(); assert.deepEqual([x.g.state().state, x.g.state().reason, x.g.state().enabled, x.g.state().prepared], ["off", "disabled", false, true]); assert.equal(x.g.preparedOn(KIM.gateway), false); m.boots = 0;
  const y = guestOn(m, { dir: x.dir }); await y.g.setAccount(KIM); assert.deepEqual([y.g.state().state, y.g.state().reason], ["off", "disabled"]); assert.equal(await y.g.wake(), false); assert.equal(m.boots, 0); assert.equal(await y.g.enable(), true); assert.equal(y.g.preparedOn("https://acme.test/ui/"), true); assert.equal(y.g.preparedOn("https://other.test"), false);
});
test("세션을 세지 못했으면 ★ 도는 것으로 대한다. 끄거나 계정을 옮기지 않고, 다시 세면 그때부터 잰다", async () => {
  const m = machine(), x = await ready(m); m.sandboxes = 2; await x.g.tick(); m.status = { sandboxes: undefined }; x.pass(3_600_000); await x.g.tick(); await x.g.setAccount(LEE); await x.g.tick();
  assert.deepEqual([x.g.state().state, x.g.sessions(), x.g.account().member], ["ready", 2, "kim"]); m.status = {}; m.sandboxes = 0; await x.g.tick(); assert.equal(x.g.account().member, "lee");
  const n = machine(), y = await ready(n); n.status = { sandboxes: undefined }; y.pass(3_600_000); await y.g.tick(); n.status = {}; y.pass(1000); await y.g.tick(); assert.equal(y.g.state().state, "ready", "세지 못한 동안을 쉰 것으로 쳤다"); y.pass(600_000); await y.g.tick(); assert.equal(y.g.state().state, "idle");
});
test("데이터 디스크가 상했으면 ★ 까닭과 할 일을 말하고, 판을 의심하거나 되풀이해 켜지 않는다. 지우고 다시 준비할 수 있다", async () => {
  const m = machine(), x = await ready(m); await x.g.quit(); m.broken = "disk-damaged"; m.boots = 0; const y = guestOn(m, { dir: x.dir }); await y.g.setAccount(KIM); assert.equal(await y.g.wake(), false);
  assert.deepEqual([y.g.state().state, y.g.state().reason, m.boots, m.vms.length], ["off", "disk-damaged", 1, 0]); assert.match(y.g.state().text, /지우기/); assert.equal(y.settings().good, "2026.1-1"); y.pass(3_600_000); await y.g.tick(); assert.equal(m.boots, 1);
  await y.g.remove(); m.broken = null; assert.equal(await y.g.enable(["claude"]), true);
  const n = machine(), a = await ready(n); await a.g.quit(); const next = { ...BODY, vmlinuz: Buffer.from("새 커널") }, b = guestOn(n, { dir: a.dir, release: release("2026.2-1", next), request: server(next) }); await b.g.setAccount(KIM); await until(() => existsSync(join(a.dir, "files", "2026.2-1", "release.json"))); n.broken = "disk-damaged"; n.boots = 0;
  assert.equal(await b.g.wake(), false); assert.deepEqual([n.boots, b.g.state().reason, b.settings().bad], [1, "disk-damaged", undefined], "디스크 탓인데 앞 판으로 다시 켜 본다");
});
test("여러 곳에서 깨워도 한 번만 켠다", async () => {
  const m = machine(), x = await ready(m); x.pass(600_000); await x.g.tick(); assert.equal(x.g.state().state, "idle"); m.boots = 0;
  assert.deepEqual(await Promise.all([x.g.wake(), x.g.wake(), x.g.wake()]), [true, true, true]); assert.equal(m.boots, 1);
});
test("유휴 ★ 세션이 있으면 끄지 않고, 없어진 때부터 센다", async () => {
  const m = machine(), x = await ready(m); m.sandboxes = 1; x.pass(3_600_000); await x.g.tick(); assert.equal(x.g.state().state, "ready");
  m.sandboxes = 0; x.pass(599_000); await x.g.tick(); assert.equal(x.g.state().state, "ready"); x.pass(1000); await x.g.tick(); assert.equal(x.g.state().state, "idle"); assert.equal(m.vms.length, 0);
});
test("갑자기 죽으면 ★ 일하던 세션이 있을 때만 다시 켠다 · 자꾸 죽으면 멈추고 말한다", async () => {
  const m = machine(), x = await ready(m); m.vms[0].stop(1); await until(() => x.g.state().state === "idle"); assert.equal(m.vms.length, 0);
  await x.g.wake(); m.sandboxes = 2; await x.g.tick(); m.vms[0].stop(1); await until(() => x.g.state().state === "ready" && m.vms.length === 1);
  await x.g.tick(); m.vms[0].stop(1); await until(() => x.g.state().reason === "start-failed"); assert.equal(m.vms.length, 0);
});
test("계정 전환 ★ 도는 작업이 있으면 끝난 다음에 옮긴다 · 디스크와 폴더가 섞이지 않는다", async () => {
  const m = machine(), x = await ready(m); await x.g.addFolder("/Users/kim/일", true); m.sandboxes = 1; await x.g.tick(); await x.g.setAccount(LEE); assert.equal(x.g.account().member, "kim"); assert.equal(m.vms.length, 1);
  m.sandboxes = 0; await x.g.tick(); assert.equal(x.g.account().member, "lee"); assert.equal(m.vms.length, 0); assert.ok(x.reports.includes("off/signed-out"));
  assert.deepEqual([x.g.state().state, x.g.state().folders], ["needs-consent", []]); m.take(); await x.g.enable(); const disk = m.log.find((l) => l[0] === "켬")[2]; assert.ok(!disk.includes(accountKey(KIM.gateway, "kim")) && disk.includes(accountKey(LEE.gateway, "lee")));
});
test("로그아웃 ★ 도는 작업이 있어도 바로 끈다", async () => {
  const m = machine(), x = await ready(m); m.sandboxes = 3; await x.g.tick(); await x.g.setAccount(null, { force: true }); assert.equal(m.vms.length, 0); assert.equal(x.reports.at(-1), "off/signed-out"); assert.deepEqual([x.g.state().state, x.g.state().reason], ["off", "signed-out"]);
});
test("준비하는 도중에 로그아웃하면 켜지 않는다", async () => {
  const m = machine(); let go; const gate = new Promise((r) => { go = r; }), s = server(), x = guestOn(m, { request: async (u, o) => { await Promise.race([gate, new Promise((_, no) => o.signal?.addEventListener("abort", () => no(o.signal.reason)))]); return s(u, o); } });
  await x.g.setAccount(KIM); const p = x.g.enable(); await until(() => x.g.state().reason === "download"); await x.g.setAccount(null, { force: true }); go(); assert.equal(await p, false); assert.equal(m.boots, 0); assert.equal(x.g.state().reason, "signed-out");
});
test("폴더 ★ 호스트가 먼저 열고 막는다 · 끊겼다 이어지면 새 이름표를 쓴다 · 까닭을 말한다", async () => {
  const m = machine(), x = await ready(m), id = await x.g.addFolder("/Volumes/usb/일", true); assert.deepEqual(m.ops(), ["folder", "호스트 공유", "folders"]);
  assert.deepEqual(m.take().at(-1)[1].folders.map((f) => [f.name, f.source, f.write]), [["일", "virtiofs:mnt1", true]]);
  m.shareFails.add("/Volumes/usb/일"); await x.g.tick(); assert.deepEqual([x.g.state().folders[0].ok, x.g.state().folders[0].reason], [false, "folder-unavailable"]); assert.deepEqual(m.take().find((l) => l[0] === "folders")[1].folders, []);
  m.shareFails.clear(); await x.g.tick(); assert.equal(m.take().find((l) => l[0] === "folders")[1].folders[0].source, "virtiofs:mnt2"); assert.equal(x.g.state().folders[0].ok, true);
  await x.g.tick(); assert.ok(!m.take().some((l) => l[0] === "folders"), "바뀐 것이 없는데 다시 붙인다"); await x.g.removeFolder(id); assert.deepEqual(m.ops(), ["호스트 공유", "folders"]); assert.deepEqual(m.log[0][1], []);
});
test("폴더 — 거절된 폴더와 같은 폴더는 남기지 않는다 · 꺼져 있어도 연결해 둘 수 있다", async () => {
  const m = machine({ folder: (p) => (p === "/" ? { ok: false, reason: "folder-too-wide" } : { ok: true, identity: "같은 폴더" }) }), x = await ready(m);
  await assert.rejects(x.g.addFolder("/", true), /folder-too-wide/); await x.g.addFolder("/a", false); await assert.rejects(x.g.addFolder("/b", true), /folder-already/); assert.equal(x.g.state().folders.length, 1);
  await x.g.disable(); m.take(); await x.g.enable(); assert.deepEqual(m.log.find((l) => l[0] === "folders")[1].folders.map((f) => f.write), [false]);
});
test("폴더 ★ 겹치는 폴더는 받지 않는다 · 이름만 비슷한 폴더는 받는다", async () => {
  const m = machine(), x = await ready(m); await x.g.addFolder("/w/일", true); for (const p of ["/w/일/안쪽", "/w", "/W/일/안쪽"]) await assert.rejects(x.g.addFolder(p, false), /folder-overlaps/, p); await x.g.addFolder("/w/일2", false); assert.equal(x.g.state().folders.length, 2);
  const n = machine(), y = await ready(n, { platform: "win32", arch: "x64" }); await y.g.addFolder("D:\\일", true); for (const p of ["D:\\일\\안쪽", "d:\\일\\안쪽\\", "D:\\"]) await assert.rejects(y.g.addFolder(p, false), /folder-overlaps/, p); await y.g.addFolder("D:\\일2", false);
});
test("절전 ★ 먼저 통신을 막고 알린다 · 자는 동안 깨우지 않는다 · 깨어나면 시각을 넘긴다 · 못 돌아오면 다시 켠다", async () => {
  const m = machine(), x = await ready(m); await x.g.suspend(); assert.deepEqual(m.ops(), ["suspend"]); assert.equal(x.reports.at(-1), "off/sleeping"); assert.equal(await x.g.wake(), false); m.take(); x.pass(9e6); await x.g.tick(); assert.deepEqual(m.ops(), [], "자는 동안 유휴로 끈다");
  await x.g.resume(); assert.equal(m.take()[0][0], "resume"); assert.equal(x.g.state().state, "ready"); await x.g.suspend(); m.guestFails.add("resume"); m.boots = 0; await x.g.resume(); assert.equal(m.boots, 1); assert.equal(x.g.state().state, "ready");
});
test("켜는 도중에 잠들었다 깨어나도 ★ «쉬는 중» 이라고 알리지 않는다 · 하던 준비가 그대로 끝난다", async () => {
  const m = machine(), a = await ready(m); await a.g.quit(); const x = guestOn(m, { dir: a.dir }); await x.g.setAccount(KIM); assert.equal(x.g.state().state, "idle"); let during; m.onBoot = () => { m.onBoot = null; during = (async () => { x.reports.length = 0; await x.g.suspend(); await x.g.resume(); return [...x.reports]; })(); };
  assert.equal(await x.g.wake(), true); assert.deepEqual((await during).filter((r) => r.startsWith("idle")), [], "켜는 중인데 꺼졌다고 알린다"); assert.equal(x.g.state().state, "ready");
});
test("네트워크 ★ 이 컴퓨터의 주소를 켤 때 알리고, 다른 망으로 옮기면 다시 알린다 · 깨어날 때는 통신을 열기 전에", async () => {
  const m = machine(), x = guestOn(m), told = () => m.take().filter((l) => l[0] === "network").map((l) => l[1].hosts.join()); await x.g.setAccount(KIM); await x.g.enable();
  assert.deepEqual(m.log.find((l) => l[0] === "configure")[1].hosts, ["192.168.0.7"]); await x.g.tick(); assert.deepEqual(told(), [], "그대로인 주소를 또 알린다");
  m.addresses = ["10.1.0.9", "192.168.0.7"]; await x.g.tick(); await x.g.tick(); assert.deepEqual(told(), ["10.1.0.9,192.168.0.7"]);
  m.guestFails.add("network"); m.addresses = ["10.1.0.10"]; await x.g.tick(); m.guestFails.clear(); await x.g.tick(); await x.g.tick(); assert.deepEqual(told(), ["10.1.0.10", "10.1.0.10"], "알리지 못했으면 다음 점검에서 다시 알린다");
  await x.g.suspend(); m.take(); m.addresses = ["172.20.10.2"]; await x.g.resume(); assert.deepEqual(m.ops().slice(0, 2), ["network", "resume"]);
  const nic = (family, address, internal = false) => ({ family, address, internal });
  assert.deepEqual(ownAddresses({ lo0: [nic("IPv4", "127.0.0.1", true)], en0: [nic("IPv6", "fe80::1"), nic("IPv4", "192.168.0.7")], utun4: [nic("IPv4", "10.8.0.2")], bridge100: undefined }), ["10.8.0.2", "192.168.0.7"]);
});
test("사내 네트워크 ★ 도는 작업을 멈추지 않고 켜고 끈다 · 켜는 중에 바꾸면 다 켠 다음에 맞춘다 · 거두지 못하면 다시 켜서라도 거둔다", async () => {
  const m = machine(), x = await ready(m), lan = () => m.log.filter((l) => l[0] === "network").map((l) => l[1].lan); m.boots = 0;
  await x.g.setLan(true); await x.g.setLan(true); assert.deepEqual(lan(), [true]); assert.equal(x.g.state().lan, true); await x.g.setLan(false); assert.deepEqual(lan(), [true, false]); assert.equal(m.boots, 0, "멈추지 않아도 되는 작업을 멈춘다");
  await x.g.setLan(true); m.take(); m.guestFails.add("network"); await x.g.setLan(false); m.guestFails.clear(); assert.equal(m.boots, 1); assert.equal(m.log.find((l) => l[0] === "configure")[1].lan, false); assert.equal(x.g.state().state, "ready");
  await x.g.disable(); m.take(); const on = x.g.enable(); await until(() => m.ops().includes("configure")); await x.g.setLan(true); await on; assert.equal(m.log.find((l) => l[0] === "configure")[1].lan, false); assert.deepEqual(lan(), [true]);
});
test("연결을 끊은 컴퓨터 ★ 끄고 기다리다가 다시 허용하면 돌아온다", async () => {
  let cut = false; const m = machine(), x = await ready(m, { fail: () => (cut ? 403 : 0) }); cut = true; x.pass(60_000); await x.g.tick(); await until(() => x.g.state().reason === "cut" && m.vms.length === 0);
  x.pass(60_000); await x.g.tick(); assert.equal(x.g.state().reason, "cut"); assert.equal(await x.g.wake(), false); assert.equal(x.g.state().reason, "cut"); cut = false; x.pass(60_000); await x.g.tick(); await until(() => x.g.state().state === "idle");
});
test("지우기 — 이 계정의 디스크와 노드를 지우고, 다른 계정이 쓰는 파일은 둔다", async () => {
  const m = machine(), x = await ready(m); await x.g.setAccount(LEE); await x.g.enable(); await x.g.remove(); assert.deepEqual(x.calls.at(-1).slice(0, 2), ["DELETE", "/api/ui/nodes/guest-1"]); assert.deepEqual([x.g.state().state, x.g.state().reason, x.g.state().enabled], ["needs-consent", "not-enabled", false]);
  assert.deepEqual(await readdir(join(x.dir, "data")), [`${accountKey(KIM.gateway, "kim")}.qcow2`]); assert.ok(existsSync(join(x.dir, "files", "2026.1-1"))); await x.g.setAccount(KIM); await x.g.remove(); assert.deepEqual(await readdir(join(x.dir, "files")), []); assert.deepEqual(await readdir(join(x.dir, "data")), []);
});
test("지우는 사이에 창이 다른 워크스페이스로 옮겨가도 ★ 지금 계정의 것만 지운다", async () => {
  const m = machine(), x = await ready(m), disk = (who) => join(x.dir, "data", `${accountKey(who.gateway, who.member)}.qcow2`); await x.g.disable(); await x.g.setAccount(LEE); await x.g.enable(); await x.g.disable(); await x.g.setAccount(KIM); assert.ok(existsSync(disk(KIM)) && existsSync(disk(LEE)));
  await x.g.enable(); const gone = x.g.remove(); await x.g.setAccount(LEE); await gone; assert.ok(!existsSync(disk(KIM)) && existsSync(disk(LEE))); assert.deepEqual(Object.keys(x.settings().accounts), [accountKey(LEE.gateway, "lee")]);
});

// ── 앱이 떠나고 다시 붙기 (#6922) ──
/** 작업 n개가 도는 채로 앱이 떠난 뒤의 컴퓨터. 다음 앱은 again() 으로 뜬다. */
async function away(n = 2, o) {
  const m = machine(), x = await ready(m, o); m.sandboxes = n; await x.g.tick(); assert.equal(x.g.leave(), true); await until(() => m.ops().includes("떠남")); m.boots = 0; m.take(); x.reports.length = 0; x.calls.length = 0;
  return { m, x, again: (y) => guestOn(m, { dir: x.dir, ...y }) };
}
/** 새로 뜬 앱이 하는 차례다(guest-app sync). 켜져 있는 것부터 맡고, 그다음에 로그인을 따라간다. */
const arrive = async (y, who = KIM, how) => { await y.g.adopt(); await y.g.setAccount(who, how); };
test("업데이트 ★ 도는 작업을 켜 둔 채 떠나고, 새로 뜬 앱이 그 가상 머신에 다시 붙는다 · 다시 켜지도, 토큰을 새로 받지도, 꺼졌다고 알리지도 않는다", async () => {
  const { m, x, again } = await away(2); assert.equal(m.vms.length, 1); assert.equal(x.g.running(), false); await x.g.tick(); assert.deepEqual([x.reports, m.ops()], [[], []], "떠난 앱이 말을 한다");
  const y = again(); await arrive(y); assert.deepEqual([y.g.state().state, y.g.state().sessions, y.g.running(), y.g.busy()], ["ready", 2, true, false]); assert.equal(y.g.account().member, "kim"); assert.equal(m.vms.length, 1); assert.equal(m.boots, 0, "다시 켰다");
  assert.ok(!m.ops().some((o) => ["켬", "끔", "configure"].includes(o)), m.ops().join()); assert.ok(!y.calls.some((c) => c[1] === "/api/ui/nodes/guest"), "토큰을 새로 받아 도는 노드의 것을 무효로 만든다"); await until(() => y.reports.length); assert.deepEqual([...x.reports, ...y.reports], ["ready"]);
  assert.equal(y.g.state().size.memoryMb, 8192); await y.g.tick(); assert.equal(y.g.state().state, "ready"); await y.g.quit(); await until(() => m.vms.length === 0);
});
test("앱이 오류로 꺼졌다가 다시 떠도 같다 · 그 뒤로도 평소처럼 쉬면 끄고, 부르면 다시 켠다", async () => {
  const m = machine(), x = await ready(m); m.sandboxes = 1; await x.g.tick(); m.vms[0].removeAllListeners("exit"); m.vms[0].stdin.end(); await until(() => m.ops().includes("떠남")); m.boots = 0;   // 앱이 갑자기 사라졌다. 통로가 닫히고, 죽은 앱은 아무 소식도 듣지 못한다
  const y = guestOn(m, { dir: x.dir }); await arrive(y); assert.deepEqual([y.g.state().sessions, m.boots], [1, 0]);
  m.sandboxes = 0; y.pass(599_000); await y.g.tick(); assert.equal(y.g.state().state, "ready"); y.pass(601_000); await y.g.tick(); assert.deepEqual([y.g.state().state, m.vms.length], ["idle", 0]); assert.equal(await y.g.wake(), true); assert.equal(m.boots, 1);
});
test("다시 붙으면 연결한 폴더와 네트워크를 그대로 맞춘다 · 폴더의 이름표가 바뀌지 않는다", async () => {
  const m = machine(), x = await ready(m); await x.g.addFolder("/Users/kim/일", true); await x.g.setLan(true); m.sandboxes = 1; await x.g.tick(); const tag = x.settings().accounts[accountKey(KIM.gateway, "kim")].folders[0].tag; x.g.leave(); await until(() => m.ops().includes("떠남")); m.take();
  const y = guestOn(m, { dir: x.dir }); await arrive(y); assert.deepEqual(m.log.find((l) => l[0] === "호스트 공유")[1], [tag]); assert.deepEqual(m.log.find((l) => l[0] === "folders")[1].folders.map((f) => [f.name, f.source, f.write]), [["일", `virtiofs:${tag}`, true]]); assert.equal(m.log.find((l) => l[0] === "network")[1].lan, true); assert.equal(y.g.state().folders[0].ok, true);
});
test("★ 켜져 있던 것이 다른 계정의 것이면 그 작업이 끝난 다음에 옮긴다 · 그 계정의 로그인이 풀렸으면 바로 끈다", async () => {
  const a = await away(1), y = a.again(); await arrive(y, LEE); assert.equal(y.g.account().member, "kim", "남의 작업을 끊고 옮긴다"); assert.equal(a.m.vms.length, 1); a.m.sandboxes = 0; await y.g.tick(); assert.equal(y.g.account().member, "lee"); assert.equal(a.m.vms.length, 0);
  const b = await away(3), z = b.again(); await arrive(z, null, { force: true }); assert.equal(b.m.vms.length, 0); assert.equal(z.reports.at(-1), "off/signed-out"); assert.equal(z.g.account(), null);
});
test("★ 맡을 수 없는 것이면 끄고 처음부터 켠다 · 설정을 마치지 못했거나, 껐거나, 판의 파일이 없거나, 무엇인지 말하지 않는다", async () => {
  const cases = { "설정을 마치지 못했다": ({ m }) => { m.status = { configured: false }; }, "사람이 껐다": (_, s) => { Object.values(s.accounts)[0].off = true; }, "판의 파일이 없다": ({ x }) => { writeFileSync(join(x.dir, "files", "2026.1-1", "release.json"), "깨짐"); }, "무엇인지 말하지 않는다": ({ m }) => { delete m.vms[0].spec.app; } };
  for (const [why, make] of Object.entries(cases)) { const a = await away(1), f = join(a.x.dir, "settings.json"), s = JSON.parse(readFileSync(f, "utf8")); make(a, s); writeFileSync(f, JSON.stringify(s)); const y = a.again(); await arrive(y); assert.equal(a.m.ops().filter((o) => o === "끔").length, 1, why); assert.notEqual(y.g.state().sessions, 1, why); await y.g.quit(); }
});
test("다시 붙은 뒤 상태를 바로 답하지 못해도 도는 작업을 끊지 않는다 · 켜 둔 것이 없으면 종전처럼 쉰다", async () => {
  const a = await away(2); a.m.guestFails.add("status"); const y = a.again(); await arrive(y); assert.deepEqual([y.g.state().state, a.m.vms.length], ["ready", 1]); a.m.guestFails.clear(); await y.g.tick(); assert.equal(y.g.state().sessions, 2);
  const m = machine(), x = await ready(m); await x.g.quit(); await until(() => m.vms.length === 0); m.take(); const z = guestOn(m, { dir: x.dir }); await arrive(z); assert.equal(z.g.state().state, "idle"); assert.ok(!m.ops().includes("다시 붙음"));
});
test("설정을 다시 보내야 하면 ★ 다시 붙은 앱은 토큰을 새로 받아 보낸다", async () => {
  const a = await away(1), y = a.again(); await arrive(y); a.m.take(); a.m.status = { configured: false }; await y.g.tick(); const sent = a.m.log.find((l) => l[0] === "configure")[1]; assert.deepEqual([sent.nodeToken, sent.slug, sent.image, sent.gateway, sent.member], ["비밀", "acme", "0c400d28", "https://acme.test", "kim"]);
  assert.equal(y.calls.filter((c) => c[1] === "/api/ui/nodes/guest").length, 1); assert.equal(a.m.vms.length, 1);
});
test("새 앱이 새 판을 가져왔으면 ★ 도는 것은 그대로 두고 뒤에서 받아, 다음에 켤 때 바꾼다", async () => {
  const next = { ...BODY, vmlinuz: Buffer.from("새 커널") }, s = server(next), a = await away(1), y = a.again({ release: release("2026.2-1", next), request: s }); await arrive(y); assert.equal(a.m.boots, 0); assert.equal(y.g.state().sessions, 1); await until(() => existsSync(join(a.x.dir, "files", "2026.2-1", "release.json"))); await settle(); assert.equal(a.m.vms.length, 1);
  a.m.sandboxes = 0; y.pass(601_000); await y.g.tick(); a.m.take(); await y.g.wake(); assert.match(a.m.log.find((l) => l[0] === "켬")[1], /2026\.2-1/);
});
test("앱과 실행기를 잇는 통로만 끊기면 다시 붙는다 ★ 꺼졌다고 말하지 않는다(서버가 그 안의 세션을 끝난 것으로 적는다) · 가상 머신까지 꺼졌으면 말하고 다시 켠다", async () => {
  const a = await away(1), y = a.again(); await arrive(y); await until(() => y.reports.length); a.m.take(); a.m.vms[0].to.stop(1); await until(() => a.m.ops().includes("다시 붙음") && y.g.running() && !y.g.busy()); await settle(); assert.deepEqual([y.g.state().state, a.m.boots, a.m.vms.length, y.g.state().sessions, y.reports], ["ready", 0, 1, 1, ["ready"]]);
  a.m.vms[0].stop(1); await until(() => a.m.boots === 1 && y.g.state().state === "ready"); assert.ok(y.reports.includes("idle"), y.reports.join());
});
test("켜 둘 수 없으면 떠나지 않는다 ★ 켜는 중이거나, 꺼져 있거나, 버티지 못하는 실행기다 · 그때 도는 작업이 있으면 바쁘다", async () => {
  const m = machine(), x = guestOn(m); await x.g.setAccount(KIM); assert.equal(x.g.leave(), false); let during; m.onBoot = () => { during = x.g.leave(); }; await x.g.enable(); assert.equal(during, false); assert.equal(x.g.state().state, "ready");
  const old = machine(); old.stays = false; const y = await ready(old); old.sandboxes = 1; await y.g.tick(); assert.deepEqual([y.g.busy(), y.g.leave(), old.vms.length, y.g.state().state], [true, false, 1, "ready"]);
});
test("실행기에 버티는 시간과 누구의 것인지를 알려 준다 · 토큰은 싣지 않는다 · 앱 밖에 두지 못한 실행기에는 버티라고 하지 않는다", async () => {
  const m = machine(); await ready(m); assert.equal(m.specs[0].linger, 600); assert.deepEqual(m.specs[0].app, { ...KIM, version: "2026.1-1" }); assert.ok(!JSON.stringify(m.specs[0]).includes("비밀"));
  const n = machine(), g = createGuest({ dir: tmp(), runner: "/runner", stays: false, release: release(), ...HERE, run: n.run, request: server(), deviceName: () => "", addresses: () => [], api: async (_, p) => (p === "/api/ui/nodes/guest" ? { node: "guest-1", token: "t", member: "kim", workspace: { id: "w", slug: "a" } } : {}) }); await g.setAccount(KIM); await g.enable(); assert.equal("linger" in n.specs[0], false); assert.equal(g.leave(), false); await g.quit();
});
test("적용하지 못해 앱이 그대로 남으면 같은 앱이 다시 붙는다", async () => {
  const { m, x } = await away(1); await arrive(x); assert.deepEqual([x.g.state().state, x.g.state().sessions, m.boots, m.vms.length], ["ready", 1, 0, 1]); x.pass(60_000); await x.g.tick(); await until(() => x.reports.includes("ready"));
});
test("세션 수 ★ 끝낼 때는 새로 센다 · 답이 없으면 앞서 센 수를 쓴다", async () => {
  const m = machine(), x = await ready(m); assert.equal(await x.g.count(), 0); m.sandboxes = 2; assert.equal(x.g.sessions(), 0); assert.equal(await x.g.count(), 2, "방금 연 세션을 모르고 앱을 끝낸다"); m.guestFails.add("status"); assert.equal(await x.g.count(), 2); m.guestFails.clear(); m.status = { sandboxes: undefined }; assert.equal(await x.g.count(), 2); await x.g.quit(); assert.equal(await x.g.count(), 0);
});
/** 시간을 돌리는 시험에서, 그 사이에 쌓인 일을 다 하게 한다. */
const pump = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
test("다시 붙은 뒤 상태를 계속 답하지 못하면 ★ 세션이 없다고 치지 않는다 — 앱을 종료해도 끄지 않고, 잠깐 답이 없다고 다시 켜지도 않는다", async () => {
  const a = await away(2); a.m.guestFails.add("status"); const y = a.again(); await arrive(y); assert.equal(await y.g.count(), 1); for (let i = 0; i < 5; i++) await y.g.tick(); assert.deepEqual([a.m.vms.length, a.m.boots, y.g.running(), y.reports.includes("idle")], [1, 0, true, false]);
  await y.g.setAccount(LEE); assert.equal(y.g.account().member, "kim", "세지 못한 세션을 끊고 옮긴다");
  const b = await away(1, { harnesses: ["claude"] }), had = () => b.x.settings().accounts[accountKey(KIM.gateway, "kim")].tools.ids; assert.deepEqual(had(), ["claude"]); b.m.guestFails.add("status"); await arrive(b.again()); assert.deepEqual(had(), ["claude"], "받아 둔 도구를 없는 것으로 적어, 쉬던 컴퓨터가 도구를 받으려고 켜진다");
});
test("통로 ★ 잇는 프로세스만 끝나면 다시 잇는다 · 그 사이에 보낸 말과 물음도 간다 · 답이 늦으면 또 해 본다 · 붙을 곳이 없으면 그때 끝난 것이다", async () => {
  const opens = [], open = () => new Promise((ok, no) => opens.push({ ok, no })), one = (name) => { const l = { name, sent: [], left: 0, heard: Promise.resolve(), send: (o) => l.sent.push(o), call: async (op) => `${name}:${op}`, host: async (_c, e) => `${name}:${e}`, leave: () => { l.left++; }, kill() {} }; l.exited = new Promise((ok) => { l.die = ok; }); return l; };
  const start = async (l) => { const p = steadyLink(open, { pause: async () => {} }); opens.shift().ok({ link: l, hello: { pid: 2 ** 30 } }); return (await p).link; }, soon = () => new Promise((r) => setImmediate(r)); let end = null;
  const a = one("가"), b = one("나"), l = await start(a); void l.exited.then((x) => { end = x; }); l.send(1); assert.deepEqual(a.sent, [1]); a.die({ code: 0 }); await soon(); l.send(2); const asked = [l.call("status"), l.host({}, "shared")]; opens.shift().no(Error("답이 늦다")); await soon(); assert.equal(end, null); opens.shift().ok({ link: b, hello: {} }); assert.deepEqual(await Promise.all(asked), ["나:status", "나:shared"]); assert.deepEqual([a.sent, b.sent], [[1], [2]]);
  b.die({ code: 7 }); await soon(); await assert.rejects(l.call("status", {}, 20), /timeout: status/, "다시 잇는 동안 끝없이 기다린다"); opens.shift().ok(null); await soon(); assert.deepEqual([end, opens.length], [{ code: 7 }, 0]);
  const c = one("다"), d = one("라"), k = await start(c); c.die({}); await soon(); k.leave(); opens.shift().ok({ link: d, hello: {} }); await k.exited; assert.equal(d.left, 1, "떠났는데 새로 이은 통로가 실행기를 붙들고 있다"); assert.equal(opens.length, 0);
  const none = steadyLink(open); opens.shift().ok(null); assert.equal(await none, null);
  //  다시 잇는 프로세스를 띄우지 못하는 것은 붙을 곳이 없는 것이 아니다. 몇 번 더 해 보고, 끝내 안 되면 돌볼 수 없는 가상 머신을 끈 다음에 끝났다고 한다
  let tries = 0, waits = 0; const e = one("마"), hurt = await steadyLink(async () => { if (!tries++) return { link: e, hello: { pid: 2 ** 30 } }; throw Error("spawn UNKNOWN"); }, { pause: async () => { waits++; } }); e.kill = () => { e.killed = true; }; e.die({ code: 0 }); await hurt.link.exited; assert.ok(tries > 3 && tries < 30 && waits >= tries - 2, `${tries}번 해 보고 ${waits}번 쉬었다`); assert.equal(e.killed, true, "살아 있을 수 있는 가상 머신을 두고 꺼졌다고 한다");
});
test("잇는 통로가 끊긴 바로 그때 ★ 종료하면 도는 세션을 알고 · 로그아웃하면 끄고 되살리지 않고 · 업데이트하면 켜 둔 채 떠난다", async () => {
  const cut = async (n) => { const a = await away(n), y = a.again(); await arrive(y); await until(() => y.reports.length); a.m.take(); y.reports.length = 0; a.m.vms[0].to.stop(1); return { a, y }; };
  const q = await cut(2); assert.equal(q.y.g.running(), true, "가상 머신이 없는 줄 알고 앱이 바로 끝난다"); assert.equal(await q.y.g.count(), 2); assert.equal(q.y.g.busy(), false);
  const o = await cut(1); await o.y.g.setAccount(null, { force: true }); await settle(); assert.deepEqual([o.y.g.account(), o.y.g.running(), o.a.m.vms.length, o.y.reports], [null, false, 0, ["off/signed-out"]], "로그아웃했는데 앞사람의 세션이 계속 돈다");
  const u = await cut(1); assert.equal(u.y.g.leave(), true); await settle(); assert.deepEqual([u.y.reports, u.a.m.vms.length, u.a.m.vms[0].to], [[], 1, null], "떠난 앱이 실행기를 붙들고 있다"); const z = u.a.again(); await arrive(z); assert.equal(z.g.state().sessions, 1);
  const s = await cut(1); await s.y.g.suspend(); assert.ok(s.a.m.ops().includes("suspend"), "잠들기 전에 세션의 통신을 막지 못한다");
});
test("켜져 있는데 답이 없으면 ★ 없다고 치지 않는다 — 쉬는 중이라고 알리지도, 하나 더 켜지도 않고 다음에 다시 본다", async (t) => {
  const a = await away(1); a.m.silent = true; t.mock.timers.enable({ apis: ["setTimeout"] }); const y = a.again(); let done = null; void y.g.adopt().then((v) => { done = v; }); await pump(); t.mock.timers.tick(29_000); await pump(); assert.equal(done, null, "업데이트 직후의 바쁜 컴퓨터를 기다리지 않는다"); t.mock.timers.tick(1_500); await pump(); assert.equal(done, false); t.mock.timers.reset();
  assert.deepEqual([y.reports, y.g.account(), a.m.vms.length, a.m.boots], [[], null, 1, 0]); a.m.silent = false; assert.equal(await y.g.adopt(), true); assert.deepEqual([y.g.state().state, y.g.state().sessions], ["ready", 1]);
});
test("보안 프로그램이 실행기를 막으면(띄우자마자 오류를 던진다) 되풀이하지 않고 켜져 있는 것이 없는 것으로 본다", async () => {
  const m = machine(), x = await ready(m); await x.g.quit(); await until(() => m.vms.length === 0); const go = m.run; let tried = 0; m.run = (f, args) => { if (args[0] !== "attach") return go(f, args); tried++; throw Error("spawn UNKNOWN"); };
  const y = guestOn(m, { dir: x.dir }); assert.equal(await y.g.adopt(), true); await y.g.setAccount(KIM); assert.equal(y.g.state().state, "idle"); assert.ok(tried <= 5, `${tried}번 되풀이한다`);
  const f = await away(1), once = f.m.run; let no = 1; f.m.run = (file, args) => { if (args[0] === "attach" && no-- > 0) throw Error("spawn UNKNOWN"); return once(file, args); }; const w = f.again(); await arrive(w); assert.deepEqual([w.g.state().sessions, f.m.boots, w.reports.includes("idle")], [1, 0, false], "업데이트 직후에 백신이 한 번 막았다고 켜져 있는 것을 버려 둔다");
  const a = await away(1), run = a.m.run; let more = 0, blocked = false; a.m.run = (f, args) => { if (blocked && args[0] === "attach" && more < 2) { if (++more === 1) throw Error("spawn UNKNOWN"); const c = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} }); setImmediate(() => { c.stdout.end(); c.emit("exit", null); }); return c; } return run(f, args); }; const z = a.again(); await arrive(z); await until(() => z.reports.length); z.reports.length = 0; blocked = true; a.m.vms[0].to.stop(1); await until(() => more === 2); await until(() => z.g.state().sessions === 1 && a.m.vms[0].to); await settle(); assert.deepEqual([z.reports, a.m.vms.length, a.m.boots, z.g.state().state], [[], 1, 0, "ready"], "잠깐 띄우지 못했거나 붙는 프로세스가 답하기 전에 꺼졌다고 가상 머신이 꺼진 것으로 알린다");
});
test("통로를 다시 잇는 사이에 작업까지 멈추고 종료하면 ★ 가상 머신을 직접 끈다 — 앱만 끝나고 작업이 남아 돌면 안 된다", async () => {
  const a = await away(1), y = a.again(); await arrive(y); const killed = [], kill = process.kill; process.kill = (pid, sig) => { killed.push(pid); if (pid !== 2 ** 30) return kill(pid, sig); a.m.vms[0]?.stop(null); };
  try { a.m.silent = true; a.m.vms[0].to.stop(1); await settle(); assert.deepEqual(killed, []); const at = Date.now(); await y.g.quit(); assert.ok(Date.now() - at < 4000, "종료가 붙잡힌다"); assert.deepEqual([killed, a.m.vms.length, y.reports.at(-1)], [[2 ** 30], 0, "off/quit"]); } finally { process.kill = kill; }
});
test("켜는 길에서 다시 붙는 사이에 로그아웃하면 ★ 그 계정을 되살리지 않는다", async () => {
  const a = await away(1), y = a.again(); await y.g.setAccount(KIM); a.m.silent = true; const on = y.g.enable([]); await until(() => a.m.ops().includes("다시 붙음")); await y.g.setAccount(null, { force: true }); a.m.answer(); assert.equal(await on, false); await until(() => a.m.vms.length === 0); await settle(); assert.deepEqual([y.g.account(), y.g.running(), y.reports.includes("ready")], [null, false, false], "로그아웃한 앞사람의 세션이 계속 돈다");
});
test("막 뜬 앱이 맡는 사이에 컴퓨터가 잠들면 ★ 다 맡은 다음에 세션의 통신을 막는다", async () => {
  const a = await away(1), y = a.again(); a.m.silent = true; void y.g.adopt(); await until(() => a.m.ops().includes("다시 붙음")); const nap = y.g.suspend(); a.m.answer(); await nap; assert.ok(a.m.ops().includes("suspend"), "통신을 막지 않은 채 잠든다"); assert.equal(y.reports.at(-1), "off/sleeping");
});
test("다른 계정으로 켜려는데 켜져 있는 것이 있으면 ★ 그것부터 끈다 · 한 컴퓨터에 둘을 켜지 않는다", async () => {
  const a = await away(1), y = a.again(); await y.g.setAccount(LEE); assert.equal(await y.g.enable([]), true); assert.deepEqual([y.g.account().member, a.m.vms.length, y.g.state().sessions], ["lee", 1, 1]); const ops = a.m.ops(); assert.ok(ops.indexOf("끔") >= 0 && ops.indexOf("끔") < ops.indexOf("켬"), ops.join());
});
test("다시 붙는 사이에 ★ 사람이 끄면 꺼진 채로 둔다 · 가상 머신이 스스로 꺼지면 쉬는 것으로 돌아간다", async () => {
  const a = await away(1), y = a.again(); a.m.onShare = () => { a.m.onShare = null; void y.g.disable(); }; await y.g.adopt(); await until(() => a.m.vms.length === 0); await settle(); assert.deepEqual([y.g.state().state, y.g.state().reason, y.g.running(), y.reports], ["off", "disabled", false, ["off/disabled"]]);
  const b = await away(0), z = b.again(); b.m.onShare = (vm) => vm.stop(1); await z.g.adopt(); await until(() => !z.g.running()); await settle(); assert.deepEqual([z.g.state().state, z.reports.at(-1), b.m.boots], ["idle", "idle", 0]);
});
test("AI 도구를 받는 중이면 켜 둔 채 떠나지 않는다", async () => {
  const m = machine(), x = guestOn(m); await x.g.setAccount(KIM); m.toolHangs = true; void x.g.enable(["claude"]); await until(() => m.ops().includes("configure") && x.g.state().reason === "harness"); assert.deepEqual([x.g.busy(), x.g.leave(), m.vms.length], [true, false, 1]); await x.g.quit();
});
test("앞의 앱이 세션의 통신을 막아 둔 채 떠났으면 ★ 다시 붙은 앱이 실행권을 확인하고 연다 · 열 때까지 준비됐다고 하지 않는다", async () => {
  const a = await away(1); a.m.status = { network: "closed" }; a.m.wakeNetwork = "closed"; const y = a.again(); await arrive(y); await until(() => y.g.state().state === "preparing", "바로 연다", 3000); assert.ok(a.m.ops().includes("resume")); assert.equal(y.g.busy(), true, "통신이 막힌 채 또 떠난다");
  a.m.take(); await y.g.tick(); assert.ok(!a.m.ops().includes("resume"), "게스트가 뒤에서 여는 중인데 처음부터 다시 시킨다"); a.m.status = { network: "open" }; await y.g.tick(); assert.deepEqual([y.g.state().state, y.g.busy(), a.m.vms.length], ["ready", false, 1]);
  const b = await away(1); b.m.status = { network: "closed" }; b.m.guestFails.add("resume"); const z = b.again(); await arrive(z); await settle(); b.m.guestFails.clear(); b.m.take(); await z.g.tick(); assert.ok(b.m.ops().includes("resume"), "한 번 실패하면 세션의 통신이 막힌 채 남는다"); assert.equal(z.g.state().state, "ready");
});
test("잠들었다 깨는 중에는 앱이 스스로 다시 시작하지 않는다", async () => {
  const m = machine(), x = await ready(m); m.sandboxes = 1; await x.g.tick(); assert.equal(x.g.busy(), false); await x.g.suspend(); assert.equal(x.g.busy(), true); m.wakeNetwork = "closed"; await x.g.resume(); assert.equal(x.g.busy(), true); m.status = { network: "open" }; await x.g.tick(); assert.equal(x.g.busy(), false);
});
test("맡는 일은 앱이 떴을 때 한 번만 한다 · 맡는 사이에 앱을 끝내면 다 맡은 다음에 정한다", async () => {
  const m = machine(), x = await ready(m); await x.g.quit(); await until(() => m.vms.length === 0); let asked = 0; const run = m.run; m.run = (f, args) => { asked += args[0] === "attach"; return run(f, args); };
  const y = guestOn(m, { dir: x.dir }); for (let i = 0; i < 3; i++) await y.g.adopt(); assert.equal(asked, 1, "로그인하지 않은 동안 30초마다 실행기를 띄운다"); const never = guestOn(m); await never.g.adopt(); assert.equal(asked, 1, "켠 적이 없는 컴퓨터에서 실행기를 띄운다");
  const out = await away(1), go = out.m.run; let more = 0; out.m.run = (f, args) => { more += args[0] === "attach"; return go(f, args); }; const o = out.again(); await arrive(o); assert.equal(more, 1); await o.g.setAccount(null, { force: true }); const seen = more; await o.g.adopt(); await o.g.adopt(); assert.equal(more, seen, "맡은 것을 로그아웃하며 끈 뒤에도 자꾸 찾는다");
  const a = await away(2), z = a.again(); void z.g.adopt(); assert.equal(z.g.running(), true, "막 뜬 앱을 바로 끝내면 켜져 있는 것을 모르고 버려 둔다"); assert.equal(await z.g.count(), 2); const c = await away(1), w = c.again(); void w.g.adopt(); await w.g.quit(); await until(() => c.m.vms.length === 0);
});
test("앱 종료 ★ 끄기 시작한 뒤에는 로그인을 따라가지 않는다 — 꺼졌다고 알린 다음에 쉬는 중이라고 다시 알리면 서버가 없는 앱을 기다린다", async () => {
  const m = machine(), x = await ready(m); m.sandboxes = 1; await x.g.tick(); x.reports.length = 0; m.vms[0].stop = ((stop) => (code) => setTimeout(stop, 100, code))(m.vms[0].stop);   // 실행기가 끝나는 데 조금 걸린다. 그 사이에 30초마다 도는 로그인 확인이 들어온다
  const bye = x.g.quit(); await until(() => x.reports.includes("off/quit")); m.take(); assert.equal(await x.g.wake(), false); assert.ok(!m.ops().includes("readiness"), "끝나는 앱이 켤 준비를 한다"); await x.g.adopt(); await x.g.setAccount(KIM); await bye; await settle(); assert.deepEqual(x.reports, ["off/quit"]); assert.equal(await x.g.wake(), false); assert.equal(m.boots, 1, "끝나는 앱이 다시 켠다"); await until(() => m.vms.length === 0);
  //  처음 받는 중에 껐다
  const n = machine(), y = guestOn(n, { request: (_u, o) => new Promise((_, no) => o.signal.addEventListener("abort", () => no(o.signal.reason), { once: true })) }); await y.g.setAccount(KIM); void y.g.enable(); await until(() => y.g.state().reason === "download"); await y.g.quit(); await y.g.setAccount(KIM); await settle(); assert.deepEqual([n.boots, y.g.running(), y.g.account()], [0, false, null]);
});
test("앱 종료 ★ 쉬느라 가상 머신을 끈 그 순간에 앱이 끝나도(종료를 누르고 남아 있던 앱) 마지막 말은 «꺼졌다» 다", async () => {
  let bye = null; const m = machine(), x = guestOn(m, { onChange: () => { if (x.g?.state().state === "idle" && m.ops().includes("끔")) bye ??= x.g.quit(); }, slowReport: 40 }); await x.g.setAccount(KIM); await x.g.enable([]); m.take(); x.reports.length = 0; x.pass(601_000); await x.g.tick(); assert.ok(bye); assert.equal(await x.g.wake(), false, "끝나는 앱이 다시 켠다"); await bye; await new Promise((r) => setTimeout(r, 150)); assert.equal(x.reports.at(-1), "off/quit", x.reports.join()); assert.equal(x.reports.filter((r) => r === "idle").length, 1, x.reports.join()); assert.equal(m.boots, 1);
});
test("앱 종료 — 서버에 알리고 끄라고 한다. 기다리다 붙잡히지 않는다", async () => {
  const m = machine(), x = await ready(m), t = Date.now(); await x.g.quit(); assert.equal(x.reports.at(-1), "off/quit"); assert.ok(m.ops().includes("끔")); assert.ok(Date.now() - t < 1500);
});
test("윈도우 기능을 켜야 하면 허락을 받아 두고 기다린다 · 켜지면 준비를 이어간다", async () => {
  let restarts = 0; const readiness = { state: "needs-consent", cpus: 8, memoryMb: 16_384 }, m = machine({ readiness }), x = guestOn(m, { onRestart: () => { restarts++; } }); await x.g.setAccount(KIM); assert.equal(await x.g.enable(), false); assert.deepEqual([x.g.state().state, x.g.state().reason, x.g.state().enabled], ["needs-consent", "platform-off", true]); assert.equal(m.boots, 0);
  m.platform = "needs-reboot"; readiness.state = "needs-reboot"; assert.equal(restarts, 0, "승인 전에 재시작하라고 한다"); assert.equal(await x.g.requestPlatform(), "needs-reboot"); assert.equal(x.g.state().state, "needs-reboot"); assert.equal(restarts, 1, "재시작하라고 알리지 않는다"); assert.equal(await x.g.enable(), false); assert.equal(restarts, 1, "볼 때마다 알린다"); await x.g.quit(); readiness.state = "ready";
  const y = guestOn(m, { dir: x.dir }); await y.g.setAccount(KIM); await until(() => y.g.state().state === "ready", "재시작한 뒤 묻지 않고 이어서 준비");
});

// ── 앱 연결 ──
test("페이지가 준 값은 꼴을 본다", () => {
  assert.deepEqual(parseHarnesses({ harnesses: ["claude", "claude"] }, ["claude"]), ["claude"]); for (const x of [null, {}, { harnesses: "claude" }, { harnesses: ["rm -rf"] }, { harnesses: [1] }]) assert.equal(parseHarnesses(x, ["claude"]), null);
  assert.equal(parseFolderId({ id: "0123456789ab" }), "0123456789ab"); for (const x of [null, {}, { id: "../x" }, { id: 3 }]) assert.equal(parseFolderId(x), null); assert.equal(parseOn({ on: false }), false); assert.equal(parseOn({ on: "true" }), null);
  assert.equal(parseMemory({ gb: 8 }, [4, 8]), 8); for (const x of [null, {}, { gb: 9 }, { gb: "8" }]) assert.equal(parseMemory(x, [4, 8]), null); assert.equal(parseMemory({ gb: 8 }, undefined), null);
});
test("확인 창 ★ 이 컴퓨터에서 AI가 일해도 되는지를 묻는다 · 볼 수 있는 파일과 설치하는 크기만 적는다 · 엔터로는 시작되지 않는다 · 폴더는 읽기가 앞", () => {
  const s = { bytes: 727e6, harnesses: [{ id: "claude", name: "Claude Code", vendor: "Anthropic", bytes: 130e6 }, { id: "codex", name: "Codex", vendor: "OpenAI", bytes: 166e6 }] }, both = ["claude", "codex"], c = enableSpec({ state: s, harnesses: both });
  assert.equal(c.message, "이 컴퓨터에서 AI가 일하도록 허용할까요?"); assert.equal(c.detail, "파일은 내가 고른 폴더만 볼 수 있어요.\n허용하면 필요한 프로그램(약 1GB)을 설치해요."); assert.equal(c.title, "라이블리");
  assert.deepEqual(c.buttons, ["허용", "나중에"]); assert.equal(c.buttons[c.defaultId], "나중에"); assert.equal(c.buttons[c.cancelId], "나중에"); assert.equal(folderSpec("/a").buttons[folderSpec("/a").defaultId], "읽기만 허용");
  const size = (bytes, harnesses = []) => enableSpec({ state: { ...s, bytes }, harnesses }).detail.match(/\((약 [^)]+)\)/)?.[1];
  assert.equal(size(727e6, ["claude"]), "약 900MB"); assert.equal(size(1.52e9), "약 1.5GB"); assert.equal(size(2e6), "약 100MB"); assert.equal(size(0), undefined, "받을 것이 없는데 설치한다고 한다");
  assert.doesNotMatch(c.detail, /관리자/); assert.match(enableSpec({ state: { ...s, reason: "platform-off" }, harnesses: both }).detail, /관리자 승인[\s\S]*다시 시작/);
});
test("페이지가 알려 온 AI 계정은 아는 것만 받는다", () => {
  assert.deepEqual(parseAccounts({ accounts: ["codex", "grok", 3] }, ["claude", "codex"]), ["codex"]); for (const x of [null, {}, { accounts: null }, { accounts: "codex" }]) assert.equal(parseAccounts(x, ["codex"]), null);
});
test("준비할 때 받을 크기 ★ 같은 컴퓨터의 다른 계정이 이미 받아 두었으면 또 받는다고 하지 않는다 · 모두 지우면 다시 받는다", async () => {
  const m = machine(), fresh = guestOn(m); await fresh.g.setAccount(KIM); assert.ok(fresh.g.state().bytes > 0);
  const x = await ready(m); await x.g.setAccount(LEE); assert.equal(x.g.state().state, "needs-consent"); assert.equal(x.g.state().bytes, 0);
  const said = (bytes) => enableSpec({ state: { ...x.g.state(), bytes }, harnesses: [] }).detail; assert.doesNotMatch(said(0), /설치해요/); assert.match(said(9e8), /약 900MB/);
  await x.g.setAccount(KIM); await x.g.remove(); assert.ok(x.g.state().bytes > 0, "지웠는데 받아 두었다고 한다");
});
function app(m, o = {}) {
  const dir = o.dir ?? tmp(), releaseFile = join(dir, "r.json"), source = join(dir, "runner"), asked = []; writeFileSync(releaseFile, JSON.stringify(releaseOf())); writeFileSync(source, "실행기"); const s = { auth: { gw: "https://acme.test", headers: { Cookie: "a=1" } }, member: "kim", yes: true, answer: 0, folder: "/Users/kim/일", auto: false, ...o };
  const files = server(), sent = []; const a = createGuestApp({ dir: join(dir, "g"), source, releaseFile, hostMemory: () => null, ...HERE, hostname: () => "내 맥", hostNode: () => null, viewing: () => s.viewing ?? null, currentAuth: async () => s.auth, authFor: async (gw) => (s.auth?.gw === gw || s.also === gw ? { Cookie: "a=1" } : null),
    confirm: async (c) => { asked.push(c.message); if (s.reads) await new Promise((r) => setTimeout(r, s.reads)); return s.yes; }, ask: async (c) => { asked.push(c.message); return s.answer; }, pickFolder: async () => s.folder, autolaunch: () => s.auto, setAutolaunch: async (on) => { s.auto = on; }, changed: () => {}, prepared: o.prepared, log: () => {}, run: m.run,
    request: async (u, q) => { const p = new URL(u).pathname; if (!p.startsWith("/api")) { const r = await files(u, q); if (o.slowly) await Promise.race([o.slowly, new Promise((ok) => q?.signal?.addEventListener("abort", ok))]); q?.signal?.throwIfAborted(); return r; } if (s.down) throw new TypeError("fetch failed"); sent.push([q.method ?? "GET", p]); if (p.endsWith("whoami")) await s.slow; return Response.json(p.endsWith("whoami") ? { member_id: s.member } : p === "/api/ui/nodes/guest" ? { node: "guest-1", token: "비밀", member: "kim", workspace: { id: "w", slug: "acme" } } : {}); } });
  return { a, s, asked, files, sent };
}
test("서명된 가상 머신 프로그램 ★ 앱에 든 것의 자리를 실행기에 알려 준다 · 받은 직후 그 이름으로 한 번 불러 둔다 · 없으면 이미지의 것으로 켠다", async () => {
  const exe = "C:\\앱\\resources\\guest\\LivelySandbox.exe", m = machine(), x = await ready(m, { sandbox: exe });
  assert.equal(m.specs[0].sandbox, exe); assert.deepEqual(m.warmed, [{ dir: join(x.dir, "files", release().version, "qemu"), sandbox: exe }]);
  const n = machine(); await ready(n); assert.equal("sandbox" in n.specs[0], false); assert.equal(n.warmed[0].sandbox, "");
});
test("보안 프로그램 ★ 윈도우에서 서버에 닿지 못했을 때만 허용하라고 말한다 · 준비하기 전에는 말하지 않는다(서명한 프로그램은 묻지 않는다) · 맥에는 말하지 않는다", () => {
  const said = () => enableSpec({ state: { bytes: 1, harnesses: [] }, harnesses: [] }).detail;
  assert.doesNotMatch(said(), /보안 프로그램|LivelySandbox/); assert.doesNotMatch(platformSpec({ quiet: true, bytes: 1 }).detail, /보안 프로그램/); assert.ok(ALLOW_SANDBOX.includes(SANDBOX_EXE));
  assert.match(reasonText("server-unreachable", "win32"), /네트워크 연결을 확인해 주세요\. 보안 프로그램이 «LivelySandbox\.exe»/); assert.doesNotMatch(reasonText("server-unreachable", "darwin"), /보안 프로그램/);
  assert.doesNotMatch(reasonText("start-failed", "win32"), /보안 프로그램/); assert.equal(reasonText("없는 까닭", "win32"), "");
});
test("윈도우 실행기는 앱 밖에 복사해 쓴다 · 이름이 앱의 실행 파일과 다르다 · 앞 판은 지운다 · 맥은 앱 안의 것 그대로", () => {
  const dir = tmp(), source = join(dir, "lively-guest-win.exe"), at = () => runnerPath({ platform: "win32", source, dir }); writeFileSync(source, "하나"); const a = at();
  assert.match(a, /[\\/]bin[\\/][0-9a-f]{16}[\\/]LivelyRunner\.exe$/); assert.equal(readFileSync(a, "utf8"), "하나"); assert.equal(at(), a);
  writeFileSync(source, "둘"); const b = at(); assert.notEqual(a, b); assert.equal(readFileSync(b, "utf8"), "둘"); assert.equal(readdirSync(join(dir, "bin")).length, 1);
  assert.equal(runnerPath({ platform: "darwin", source, dir }), source); assert.equal(runnerPath({ platform: "win32", source: join(dir, "없음"), dir }), join(dir, "없음"));
  const blocked = tmp(); writeFileSync(join(blocked, "bin"), "폴더를 만들 수 없다"); assert.equal(runnerPath({ platform: "win32", source, dir: blocked }), source, "복사하지 못하면 앱이 뜨지 않는다");
});
test("앱 ★ 확인 창에서 그만두면 아무것도 받지 않는다 · 허락하면 준비하고 자동 시작도 켠다", async () => {
  const m = machine(), x = app(m, { yes: false }); await x.a.sync(); const no = await x.a.bridge.enable({ harnesses: ["claude"] }); assert.equal(no.cancelled, true); assert.equal(no.state.enabled, false); assert.deepEqual(x.files.hits, []); assert.equal(x.s.auto, false);
  x.s.yes = true; assert.equal((await x.a.bridge.enable({ harnesses: ["claude"] })).ok, true); assert.equal(x.s.auto, true); await until(() => x.a.state().state === "ready"); assert.equal((await x.a.bridge.enable({ harnesses: ["없는 도구"] })).ok, false);
});
test("앱 — 읽고 [나중에] 를 눌렀으면 기억한다 · 눈 깜짝할 사이에 닫힌 창은 답이 아니다", async () => {
  const answer = async (reads) => { const x = app(machine(), { yes: false, reads }); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); return (await x.a.bridge.state()).laterAt; };
  const [glance, read] = await Promise.all([answer(0), answer(750)]); assert.equal(glance, null); assert.ok(Math.abs(Date.now() - read) < 5000, String(read));
});
test("앱 ★ 준비한 뒤에 연결한 계정의 도구를 묻지 않고 받는다 · 사람이 뺀 도구와, 끈 컴퓨터와, 말하지 않고 준비한 컴퓨터는 받지 않는다", async () => {
  const got = (m) => m.log.filter((l) => l[0] === "harness").map((l) => l[1].id), both = { accounts: ["claude", "codex"] };
  const go = async (o) => { const m = machine(), x = app(m); await x.a.sync(); await x.a.bridge.accounts(both); assert.deepEqual(got(m), [], "준비하기 전에 받는다"); await x.a.bridge.enable(o); await until(() => x.a.state().state === "ready"); return { m, x }; };
  const a = await go({ harnesses: ["claude"], accounts: ["claude"] }); await x0(a, both); assert.deepEqual(got(a.m), ["claude", "codex"]); assert.equal(a.x.asked.length, 1, "또 묻는다"); await a.x.a.bridge.accounts(both); await pauseABit(); assert.deepEqual(got(a.m), ["claude", "codex"], "있는 도구를 또 받는다");
  for (const o of [{ harnesses: ["claude"], accounts: ["claude", "codex"] }, { harnesses: ["claude"] }]) { const b = await go(o); await b.x.a.bridge.accounts(both); await pauseABit(); assert.deepEqual(got(b.m), ["claude"], JSON.stringify(o)); }
  const c = await go({ harnesses: ["claude"], accounts: [] }); await c.x.a.bridge.disable(); await c.x.a.bridge.accounts(both); await pauseABit(); assert.deepEqual(got(c.m), ["claude"], "사람이 끈 것을 켜서 받는다"); assert.equal(c.x.a.state().state, "off");
});
test("쉬는 중에 다른 계정을 연결하면 켜서 그 도구를 받는다 · 앱을 다시 켜도 무엇을 뺐는지 기억한다", async () => {
  const m = machine(), x = guestOn(m); await x.g.setAccount(KIM); await x.g.enable(["claude"], ["claude"]); x.pass(11 * 60_000); await x.g.tick(); assert.equal(x.g.state().state, "idle"); m.boots = 0; m.take();
  x.g.follow(["claude", "codex"]); await until(() => x.g.state().harnesses.every((h) => h.installed)); assert.equal(m.boots, 1); assert.equal(x.g.state().state, "ready");
  const n = machine(), y = guestOn(n); await y.g.setAccount(KIM); await y.g.enable(["claude"], ["claude", "codex"]); await y.g.quit(); const z = guestOn(n, { dir: y.dir }); await z.g.setAccount(KIM); n.take(); z.g.follow(["claude", "codex"]); await pauseABit(); assert.deepEqual(n.ops(), []);
});
const pauseABit = () => new Promise((r) => setTimeout(r, 40)), x0 = async (a, both) => { await a.x.a.bridge.accounts(both); await until(() => a.m.log.some((l) => l[0] === "harness" && l[1].id === "codex")); };
test("처음 설치한 컴퓨터 ★ 묻지 않고 받아서 준비한다 · 자동 시작도 켠다 · 연결한 계정의 도구는 뒤따라 받는다 · 도구가 없으면 세션을 열 수 있다고 하지 않는다", async () => {
  const told = [], m = machine(), x = app(m, { prepared: (tools) => told.push(tools) }); await x.a.sync(); assert.equal(x.a.state().state, "needs-consent"); assert.equal(await x.a.begin("https://acme.test/ui/"), true);
  assert.deepEqual([x.a.state().enabled, x.a.state().quiet, x.s.auto], [true, true, true]); await until(() => x.a.state().state === "ready"); assert.deepEqual(x.asked, [], "묻지 않기로 한 준비가 창을 띄운다");
  assert.deepEqual(told, [false]); assert.equal(m.ops().includes("harness"), false, "연결하지 않은 계정의 도구를 받는다"); assert.equal((await x.a.bridge.accounts({ accounts: ["claude"] })).ok, true); await until(() => m.ops().includes("harness")); assert.deepEqual(x.asked, []);
  assert.match(preparedBanner({ tools: false, autolaunch: true }).body, /AI 계정을 연결하면.*앱도 함께 켜져요/); assert.doesNotMatch(preparedBanner({ tools: false }).body, /함께 켜져요|이제 이 컴퓨터에서 여는/); assert.equal(preparedBanner({ tools: true }).title, "준비가 끝났어요"); for (const tools of [true, false]) assert.doesNotMatch(JSON.stringify(preparedBanner({ tools, autolaunch: true })), /격리/, "알림에 기능 이름을 싣는다(원준 2026-12-24)"); assert.match(preparedBanner({ tools: true }).body, /이제 이 컴퓨터에서 여는 AI 세션은 직접 연결한 폴더만/);
});
test("처음 설치한 컴퓨터 ★ 로그인을 따라오지 못했거나 다른 워크스페이스면 시작하지 않고, 나중에 로그인한 사람에게 시작하지도 않는다 · 페이지가 시키면 여전히 묻는다", async () => {
  const x = app(machine()), auth = x.s.auth; x.s.auth = null; assert.equal(await x.a.begin("https://acme.test"), false); x.s.auth = auth; x.s.member = "lee"; await x.a.sync(); assert.equal(x.a.state().state, "needs-consent"); assert.equal(x.a.state().enabled, false, "설치하던 사람이 아닌 사람에게 말없이 준비한다");
  const y = app(machine()); for (const at of ["https://other.test", "주소가 아니다", null]) assert.equal(await y.a.begin(at), false); await y.a.sync(); assert.equal(y.a.state().enabled, false);
  assert.equal("begin" in y.a.bridge, false, "페이지가 묻지 않는 준비를 시킬 수 있다"); y.s.yes = false; assert.equal((await y.a.bridge.enable({ harnesses: ["claude"] })).cancelled, true); assert.equal(y.asked.length, 1);
});
test("처음 설치한 컴퓨터 ★ 쓸 수 없거나, 이미 준비했거나, 나중에 하겠다고 했거나, 껐거나 지웠으면 시작하지 않는다 · 앞사람이 준비했던 컴퓨터에서 다음 사람에게도 시작하지 않는다", async () => {
  const begun = async (g) => { const was = JSON.stringify(g.state()); const r = await g.begin(); await settle(); return [r, JSON.stringify(g.state()) === was]; };
  const cannot = guestOn(machine({ readiness: { state: "unsupported", reason: "cpu-too-old" } })); assert.equal(await cannot.g.begin(), false); await cannot.g.setAccount(KIM); assert.deepEqual(await begun(cannot.g), [false, true]);
  const later = guestOn(machine()); await later.g.setAccount(KIM); later.g.later(); assert.deepEqual(await begun(later.g), [false, true]);
  const on = await ready(machine()); assert.deepEqual(await begun(on.g), [false, true]); await on.g.disable(); assert.deepEqual(await begun(on.g), [false, true]);
  await on.g.setAccount(null, { force: true }); await on.g.setAccount(LEE); assert.equal(on.g.state().state, "needs-consent"); assert.deepEqual(await begun(on.g), [false, true], "앞사람이 끈 컴퓨터에서 다음 사람에게 말없이 켠다");
  await on.g.setAccount(KIM); await on.g.remove(); assert.deepEqual(await begun(on.g), [false, true], "지운 사람에게 말없이 다시 받는다");
});
test("처음 설치한 윈도우 ★ 기능을 켜는 승인을 기다리는 동안에도 받아 둔다 · 승인을 묻는 창은 까닭과 받는 양을 말한다 · 승인하면 이어간다", async () => {
  const readiness = { ...HOST, state: "needs-consent" }, m = machine({ readiness }), x = app(m); await x.a.sync(); await x.a.begin("https://acme.test");
  await until(() => x.files.hits.length >= Object.keys(BODY).length); await settle(); assert.deepEqual([x.a.state().state, x.a.state().reason, x.a.state().enabled, m.boots], ["needs-consent", "platform-off", true, 0]); assert.deepEqual(x.asked, []);
  const said = (o) => platformSpec(o).detail; assert.match(said({ quiet: true, bytes: 891e6 }), /전용 공간에서 실행하는 데 필요합니다[\s\S]*필요한 파일은 뒤에서 받고 있습니다/); for (const o of [{ quiet: true, bytes: 0 }, { quiet: false, bytes: 891e6 }, undefined]) assert.doesNotMatch(said(o), /받고 있습니다/); assert.doesNotMatch(said({ quiet: true, bytes: 891e6 }), /891MB/);
  m.platform = readiness.state = "ready"; assert.equal((await x.a.bridge.platform()).ok, true); await until(() => x.a.state().state === "ready");
});
test("처음 설치한 윈도우 ★ 승인을 미루거나 거절하거나 회사 정책으로 막히면 받던 것을 멈추고 기억한다 · 앱을 다시 켜도 받지 않는다 · 나중에 승인하면 이어받는다", async () => {
  for (const [how, set] of [["앱의 창에서 취소", (x) => { x.s.yes = false; x.s.reads = 720; }], ["관리자 승인 창에서 거절", (x, m) => { m.platform = "declined"; }], ["회사 정책", (x, m) => { m.platform = "failed"; }]]) {
    let gate; const held = new Promise((ok) => { gate = ok; }), readiness = { ...HOST, state: "needs-consent" }, m = machine({ readiness }), x = app(m, { slowly: held }); await x.a.sync(); await x.a.begin("https://acme.test"); await until(() => x.files.hits.length === 1);
    set(x, m); assert.equal((await x.a.bridge.platform()).ok, false, how); assert.ok(x.a.state().laterAt > 0, `${how}: 앱을 열 때마다 또 묻는다`); gate(); await settle(); const got = x.files.hits.length; await x.a.bridge.state(); await settle();
    assert.equal(x.files.hits.length, got, `${how}: 거절한 뒤에도 받는다`); assert.ok(got < Object.keys(BODY).length, how);
    x.s.yes = true; x.s.reads = 0; m.platform = readiness.state = "ready"; assert.equal((await x.a.bridge.platform()).ok, true, how); await until(() => x.a.state().state === "ready");
  }
});
test("미리 불러 두기 ★ 도중에 끄면 기다리지 않고 부른 것도 끝낸다", async () => {
  let killed = 0; const m = machine(), run = m.run; m.run = (file, args) => { if (args[0] !== "warm") return run(file, args); const c = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => { killed++; c.stdout.end(); c.emit("close", null); } }); m.log.push(["warm"]); return c; };
  const x = guestOn(m); await x.g.setAccount(KIM); void x.g.enable(); await until(() => m.ops().includes("warm")); assert.equal(await Promise.race([x.g.disable().then(() => true), new Promise((ok) => setTimeout(ok, 2000, false))]), true, "부른 것이 끝날 때까지 끄지 못한다"); assert.equal(killed, 1); assert.equal(x.g.state().reason, "disabled");
});
test("앱 ★ 윈도우 기능이 꺼져 있으면 허락한 자리에서 바로 승인으로 이어진다 · 거부하면 그대로 두고, 설정에서 다시 할 수 있다", async () => {
  const readiness = { ...HOST, state: "needs-consent" }, m = machine({ readiness }), x = app(m); await x.a.sync(); m.platform = "declined";
  assert.equal((await x.a.bridge.enable({ harnesses: [] })).cancelled, true); assert.equal(m.ops().filter((o) => o === "request-platform").length, 1, "승인 창을 띄우지 않았다"); assert.equal(x.asked.length, 1, "창을 두 번 물었다");
  assert.deepEqual([x.a.state().state, x.a.state().reason, x.a.state().enabled], ["needs-consent", "platform-off", true]);
  m.platform = readiness.state = "needs-reboot"; assert.equal((await x.a.bridge.platform()).ok, true); assert.equal(x.asked.length, 2); assert.equal(x.a.state().state, "needs-reboot");
});
test("앱 ★ 스위치로 껐다가 다시 켤 수 있다 · 준비하기 전에는 켜지 않는다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); assert.equal((await x.a.bridge.resume()).ok, false); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready");
  await x.a.bridge.disable(); assert.equal(m.vms.length, 0); assert.equal((await x.a.bridge.resume()).ok, true); await until(() => x.a.state().state === "ready");
});
test("앱 — 고른 메모리로 다시 켠다 · 고를 수 없는 값은 거절한다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); m.sandboxes = 1; await x.a.tick();
  assert.equal((await x.a.bridge.setMemory({ gb: 7 })).ok, false); assert.equal((await x.a.bridge.setMemory({ gb: 12, restart: "true" })).ok, true); assert.deepEqual([m.vms.length, m.specs.at(-1).memoryMb], [1, 8192]);
  assert.equal((await x.a.bridge.setMemory({ gb: 12, restart: true })).state.memory.gb, 12); await until(() => x.a.state().state === "ready"); assert.equal(m.specs.at(-1).memoryMb, 12288);
});
test("앱 ★ 다른 워크스페이스의 화면에는 앞 워크스페이스의 것을 보이지도 맡기지도 않는다", async () => {
  const m = machine(), x = app(m); x.s.viewing = "https://acme.test"; await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); x.s.answer = 1; await x.a.bridge.addFolder(); m.sandboxes = 1; await x.a.tick(); assert.equal((await x.a.bridge.state()).folders.length, 1);
  x.s.viewing = "https://other.test"; const s = await x.a.bridge.state(); assert.deepEqual([s.state, s.reason, s.folders, s.sessions, s.node, s.enabled], ["off", "elsewhere", [], 0, null, false]); assert.match(s.text, /다른 워크스페이스/); assert.ok(!JSON.stringify(s).includes("일"[0] + "\""));
  x.asked.length = 0; m.take(); for (const name of ["enable", "platform", "tool", "disable", "resume", "remove", "addFolder", "removeFolder", "setLan", "setMemory"]) { const r = await x.a.bridge[name]({ harnesses: ["claude"], id: "aaaaaaaaaaaa", on: true }); assert.equal(r.ok, false, name); assert.equal(r.state.reason, "elsewhere", name); }
  assert.deepEqual([x.asked, m.ops(), m.vms.length], [[], [], 1]); x.s.viewing = "https://acme.test/"; assert.equal((await x.a.bridge.state()).state, "ready");
});
test("앱을 새 버전으로 바꿀 때 ★ 도는 작업이 있어도 묻지 않고 켜 둔 채 떠난다 · 준비하는 중이면 앱이 스스로 다시 시작하지 않는다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); const during = []; m.onBoot = () => during.push(x.a.busy()); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); assert.deepEqual(during, [true]); await until(() => !x.a.busy());
  m.sandboxes = 1; await x.a.tick(); assert.equal(x.a.busy(), false, "작업이 도는 동안 업데이트를 미룬다"); x.asked.length = 0; assert.equal(await x.a.handOver(), true); assert.deepEqual([x.asked, m.vms.length, x.a.running()], [[], 1, false]); await until(() => m.ops().includes("떠남"));
  await x.a.sync(); assert.equal(x.a.running(), false, "앱이 끝나기 직전에 30초마다 도는 로그인 확인이 다시 붙어, 종료가 막히고 업데이트가 밀린다"); await x.a.comeBack(); assert.deepEqual([x.a.state().state, x.a.state().sessions, m.vms.length], ["ready", 1, 1], "적용하지 못했으면 다시 붙어야 한다");
});
test("앱을 새 버전으로 바꿀 때 ★ 이미 돌고 있던 로그인 확인이 떠난 다음에 끝나도 쉬는 중이라고 알리지 않는다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); await until(() => !x.a.busy()); m.sandboxes = 1; await x.a.tick(); let go; x.s.auth = { gw: "https://acme.test", headers: { Cookie: "a=2" } }; x.s.slow = new Promise((ok) => { go = ok; });
  const checking = x.a.sync(); await until(() => x.sent.at(-1)?.[1].endsWith("whoami")); assert.equal(await x.a.handOver(), true); const said = x.sent.length; go(); await checking; await settle(); assert.deepEqual([x.sent.slice(said), x.a.running(), x.a.state().reason, m.vms.length], [[], false, null, 1]);
});
test("앱을 새 버전으로 바꿀 때 ★ 켜 둘 수 없는 실행기면 묻는다 · 계속하겠다고 하면 두고, 바꾸겠다고 하면 끈다", async () => {
  const m = machine(); m.stays = false; const x = app(m); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); await until(() => !x.a.busy()); m.sandboxes = 1; await x.a.tick(); assert.equal(x.a.busy(), true); x.asked.length = 0;
  x.s.answer = 0; assert.equal(await x.a.handOver(), false); assert.equal(m.vms.length, 1); x.s.answer = 1; assert.equal(await x.a.handOver(), true); assert.equal(x.asked.length, 2); assert.equal(m.vms.length, 0); await x.a.sync(); assert.equal(x.a.state().reason, "signed-out", "앱이 끝나기 직전에 다시 켤 수 있다"); await x.a.comeBack(); assert.equal(x.a.state().state, "idle", "적용하지 못했으면 다시 쓸 수 있어야 한다");
});
test("새로 뜬 앱은 ★ 서버가 답하지 않아도 켜져 있는 것부터 맡는다 · 그동안 로그인이 풀렸으면 바로 끈다 · 다른 워크스페이스를 보고 있으면 그 작업이 끝난 다음에 옮긴다", async () => {
  const leave = async () => { const m = machine(), dir = tmp(), x = app(m, { dir }); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); await until(() => !x.a.busy()); m.sandboxes = 1; await x.a.tick(); assert.equal(await x.a.handOver(), true); await until(() => m.ops().includes("떠남")); m.take(); return { m, dir }; };
  const a = await leave(), y = app(a.m, { dir: a.dir, down: true }); await y.a.sync(); assert.deepEqual([y.a.running(), y.a.sessions(), a.m.vms.length], [true, 1, 1], "서버가 잠깐 내려가 있으면 도는 작업을 버려 둔다"); y.s.down = false; await y.a.sync(); assert.deepEqual([y.a.state().state, a.m.vms.length, a.m.ops().includes("켬")], ["ready", 1, false]);
  const b = await leave(), z = app(b.m, { dir: b.dir, auth: null }); await z.a.sync(); assert.equal(b.m.vms.length, 0, "로그아웃한 컴퓨터에서 작업이 계속 돈다"); assert.equal(z.a.running(), false);
  const c = await leave(), w = app(c.m, { dir: c.dir, auth: { gw: "https://other.test", headers: { Cookie: "b=1" } }, also: "https://acme.test", viewing: "https://other.test" }); await w.a.sync(); assert.equal(c.m.vms.length, 1); assert.deepEqual([(await w.a.bridge.state()).reason, w.a.sessions()], ["elsewhere", 1]); c.m.sandboxes = 0; await w.a.tick(); await until(() => c.m.vms.length === 0);
});
test("새로 뜬 앱은 ★ 켜져 있는 실행기가 답하지 않으면 로그인을 따라가지 않고 기다린다 — 쉬는 중이라고 알리면 서버가 그 안의 세션을 끝난 것으로 적는다", async (t) => {
  const m = machine(), dir = tmp(), x = app(m, { dir }); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); await until(() => !x.a.busy()); m.sandboxes = 1; await x.a.tick(); assert.equal(await x.a.handOver(), true); await until(() => m.ops().includes("떠남"));
  m.silent = true; const y = app(m, { dir }); t.mock.timers.enable({ apis: ["setTimeout"] }); let done = false; void y.a.sync().then(() => { done = true; }); await pump(); t.mock.timers.tick(31_000); await pump(); t.mock.timers.reset(); await until(() => done); assert.deepEqual([y.sent, m.vms.length], [[], 1]);
  m.silent = false; await y.a.sync(); assert.deepEqual([y.a.state().state, y.a.sessions(), m.vms.length], ["ready", 1, 1]);
});
test("윈도우에서 실행기를 앱 밖에 복사하지 못했으면 켜 둔 채 떠나지 않는다 — 업데이트 설치기가 앱 폴더의 프로그램을 끈다", async () => {
  for (const [blocked, linger] of [[false, 600], [true, undefined]]) { const m = machine(), dir = tmp(); if (blocked) { await mkdir(join(dir, "g")); writeFileSync(join(dir, "g", "bin"), "폴더를 만들 수 없다"); } const x = app(m, { dir }); await x.a.sync(); await x.a.bridge.enable({ harnesses: [] }); await until(() => x.a.state().state === "ready"); assert.equal(m.specs[0].linger, linger); }
});
test("앱 — 폴더는 사람이 고르고 정한 대로만 · 그만두면 연결하지 않는다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); assert.equal((await x.a.bridge.addFolder()).ok, false, "준비 전에는 연결하지 않는다"); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready");
  for (const [answer, folders] of [[2, []], [-1, []], [0, [false]]]) { x.s.answer = answer; await x.a.bridge.addFolder(); assert.deepEqual(x.a.state().folders.map((f) => f.write), folders); }
});
test("앱 ★ 로그인이 풀리면 바로 끈다 · 다른 워크스페이스를 보는 동안 도는 작업은 그대로 둔다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); m.sandboxes = 1; x.a.onEvent({ type: "device", kind: "wake", node: "guest-1" }); await new Promise((r) => setTimeout(r, 20));
  x.s.also = "https://acme.test"; x.s.auth = null; await x.a.sync(); assert.equal(m.vms.length, 1, "계정 홈을 보는 동안 작업을 끈다"); x.s.also = null; await x.a.sync(); assert.equal(m.vms.length, 0); assert.equal(x.a.state().reason, "signed-out");
});
test("앱 — 다른 기기의 부름과 다른 사건은 지나친다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); await x.a.bridge.disable(); m.boots = 0;
  assert.equal(x.a.onEvent({ type: "session", node: "guest-1" }), false); assert.equal(x.a.onEvent({ type: "device", kind: "wake", node: "guest-2" }), false); assert.equal(x.a.onEvent({ type: "device", kind: "wake", node: "guest-1" }), true); await new Promise((r) => setTimeout(r, 30)); assert.equal(m.boots, 0, "꺼 둔 것을 서버가 켠다");
});
test("앱 종료 ★ 도는 작업이 있으면 끝내지 않겠다고 답한다 · 묻지도 끄지도 않는다 · 방금 연 세션도 센다 · 작업까지 멈추라고 하면 끈다", async () => {
  const m = machine(), x = app(m); await x.a.sync(); await x.a.bridge.enable({ harnesses: ["claude"] }); await until(() => x.a.state().state === "ready"); m.sandboxes = 1; x.asked.length = 0; assert.equal(x.a.sessions(), 0); assert.equal(await x.a.quit(), false); assert.deepEqual([m.vms.length, x.a.running(), x.asked], [1, true, []]); assert.equal(await x.a.quit({ force: true }), true); await until(() => m.vms.length === 0);
  const n = machine(), y = app(n); await y.a.sync(); await y.a.bridge.enable({ harnesses: ["claude"] }); await until(() => y.a.state().state === "ready"); assert.equal(await y.a.quit(), true); await until(() => n.vms.length === 0);
});
test("까닭마다 할 말이 있다", async () => {
  const go = readFileSync(new URL("../guest-win/platform_windows.go", import.meta.url), "utf8"), named = [...go.matchAll(/"((?:windows|firmware|cpu|virtualization|memory)-[a-z0-9-]+)"/g)].map((x) => x[1]).filter((x) => !x.endsWith("-platform")); assert.ok(named.length >= 2, named.join()); for (const r of named) assert.ok(REASON_TEXT[r], `${r} 의 글이 없다`);
});

// ── 앱에 담는 QEMU (#6837) ──
test("앱에 담는 QEMU ★ 이미지의 묶음과 함께 시험한 것이 아니면 앱을 묶지 않는다", async () => {
  const { sandboxFor } = await import("../guest-qemu.mjs"), spec = sandboxFor();   // 지금 명세의 묶음이 적혀 있지 않으면 여기서 던진다
  assert.match(spec.sha256, /^[0-9a-f]{64}$/); assert.match(spec.version, /^\d+\.\d+\.\d+$/);
  for (const u of [spec.url, spec.source]) assert.match(u, /^https:\/\/github\.com\/livewithlively\/lively\/releases\//);
  assert.throws(() => sandboxFor({ sha256: "f".repeat(64) }), /묶음이 바뀌었다/);
  assert.throws(() => sandboxFor(undefined, { ...spec, sha256: "0".repeat(64) }), /아직 적지 않았다/);
});

test("실행 중 반환 — 지원하는 실행기에만 줄어든 양을 요청하고 작업과 설정을 유지한다", async () => {
  for (const supported of [true, undefined]) {
    const m = machine(); m.reclaim = supported; m.sandboxes = 1;
    const x = await ready(m);
    const sample = async (available, age = 0) => {
      x.pass(20_000);
      m.status = { at: x.now() - age, memMb: { total: 8032, available } };
      await x.g.tick();
      return m.take().filter(([op]) => op === "반환");
    };
    assert.deepEqual(await sample(4200), []);
    assert.deepEqual(await sample(3200), []);
    assert.deepEqual(await sample(4000), supported ? [["반환", 768, x.now() + 3000]] : []);
    assert.deepEqual(await sample(4000), []);
    assert.deepEqual(await sample(3300), []);
    assert.deepEqual(await sample(6000, 12_000), []);
    assert.deepEqual(await sample(6000), []);
    assert.deepEqual([m.boots, m.vms.length, x.g.state().sessions, x.g.state().size.memoryMb], [1, 1, 1, 8192]);
    await x.g.quit();
  }
});

test("실행 중 반환 — 앱이 다시 붙은 뒤 새로 잰 값만 사용한다", async () => {
  const { m, again } = await away(2);
  m.reclaim = true;
  const y = again(); await arrive(y); m.take();
  for (const available of [3100, 3800]) {
    y.pass(20_000);
    m.status = { at: y.now(), memMb: { total: 8032, available } };
    await y.g.tick();
  }
  assert.deepEqual(m.take().filter(([op]) => op === "반환"), [["반환", 640, y.now() + 3000]]);
  assert.deepEqual([m.boots, m.vms.length, y.g.state().sessions], [0, 1, 2]);
  await y.g.quit();
});

test("실행 중 반환 — 상태 수집이 늦거나 다시 확인한 사이 작업이 생기면 이전 값은 쓰지 않는다", async () => {
  for (const change of ["지연", "작업", "조회 실패"]) {
    const m = machine(); m.reclaim = true; m.sandboxes = 1;
    let during;
    const x = await ready(m, { hostMemory: () => during?.() });
    x.pass(61_000);
    m.status = { at: x.now(), memMb: { total: 8000, available: 2500 } };
    await x.g.tick();
    x.pass(20_000);
    m.status = { at: x.now(), memMb: { total: 8000, available: 4000 } };
    if (change === "지연") {
      m.unknown = (_, op) => { if (op === "status") { x.pass(4000); m.status.at = x.now(); } };
    } else {
      m.sandboxes = 0;
      during = () => {
        if (change === "작업") { m.sandboxes = 1; m.status.memMb = { total: 8000, available: 500 }; }
        else m.guestFails.add("status");
        return { pressure: true };
      };
    }
    await x.g.tick();
    assert.ok(!m.ops().includes("반환"), change);
    await x.g.quit();
  }
});
