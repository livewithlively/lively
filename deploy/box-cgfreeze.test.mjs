// box-cgfreeze(root 로 도는 세션 scope 동결 래퍼) — 래퍼 사본을 가짜 cgroup 트리에 대고 실제로 돌린다.
//  실행: node deploy/box-cgfreeze.test.mjs   (리눅스 — /proc/<pid>/io 를 읽는다)
//
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "linux") { console.log("skip — /proc 가 있는 리눅스에서만 잰다"); process.exit(0); }

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "linux", "box-cgfreeze");

let pass = 0;
const t = (name, fn) => { try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "box-cgfreeze-test-"));
const slice = path.join(dir, "lively.slice", "lively-sessions.slice");
const outside = path.join(dir, "system.slice", "docker-db.scope");
fs.mkdirSync(slice, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(outside, "cgroup.freeze"), "0\n");

//  래퍼 사본 — 슬라이스 경로 줄만 가짜 트리로 바꾼다(나머지는 한 글자도 바꾸지 않는다).
const src = fs.readFileSync(SRC, "utf8");
const SLICE_LINE = /^SLICE_DIR="[^"]*"$/m;
assert.match(src, SLICE_LINE, "래퍼의 SLICE_DIR 줄을 찾지 못했다(이 시험의 끼워 넣기 자리)");
const wrapper = path.join(dir, "box-cgfreeze");
//  systemctl 자리에는 받은 인자를 적는 가짜를 둔다.
const SYSTEMCTL_LINE = /^SYSTEMCTL="systemctl"$/m, asked = path.join(dir, "asked"), fake = path.join(dir, "systemctl");
assert.match(src, SYSTEMCTL_LINE, "래퍼의 SYSTEMCTL 줄을 찾지 못했다(이 시험의 끼워 넣기 자리)");
fs.writeFileSync(fake, `#!/bin/bash\nprintf '%s\\n' "$@" > '${asked}'\n`, { mode: 0o755 });
fs.writeFileSync(wrapper, src.replace(SLICE_LINE, `SLICE_DIR="${slice}"`).replace(SYSTEMCTL_LINE, `SYSTEMCTL="${fake}"`), { mode: 0o755 });

const scope = (name, files) => {
  const d = path.join(slice, name);
  fs.mkdirSync(d, { recursive: true });
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(d, f), body);
  return d;
};
const run = (...args) => {
  const r = spawnSync("bash", [wrapper, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

//  자기 프로세스의 write_bytes — /proc/<pid>/io 를 같은 uid 로 읽는다. 기준값을 남기려고 파일을 하나 쓰고 fsync 한다.
const fd = fs.openSync(path.join(dir, "w"), "w");
fs.writeSync(fd, Buffer.alloc(64 * 1024, 1));
fs.fsyncSync(fd);
fs.closeSync(fd);
const myWrite = () => Number(/^write_bytes:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${process.pid}/io`, "utf8"))[1]);

scope("run-u1.scope", { "io.stat": "8:0 rbytes=10 wbytes=1000 rios=1 wios=2\n259:0 rbytes=0 wbytes=24 rios=0 wios=1\n", "cgroup.procs": "", "cgroup.freeze": "0\n" });
scope("run-u2.scope", { "io.stat": "8:0 rbytes=10 rios=1\n", "cgroup.procs": `${process.pid}\n999999999\n`, "cgroup.freeze": "0\n" });
scope("not-a-scope.service", { "io.stat": "8:0 wbytes=5\n", "cgroup.procs": "", "cgroup.freeze": "0\n" });
fs.symlinkSync(outside, path.join(slice, "run-link.scope"));

t("G1 io — scope 마다 한 줄 · io.stat 에 wbytes 가 있으면 장치 합 · 없으면 살아 있는 프로세스의 write_bytes 합 · scope 가 아닌 것 · 링크는 뺀다", () => {
  const r = run("io");
  assert.equal(r.code, 0, r.err);
  const lines = r.out.trim().split("\n").sort();
  assert.equal(lines.length, 2, r.out);
  assert.equal(lines[0], "run-u1.scope 1024 io.stat");
  const m = /^run-u2\.scope (\d+) proc$/.exec(lines[1]);
  assert.ok(m, lines[1]);
  const selfWrite = myWrite();
  assert.ok(Number(m[1]) >= 64 * 1024 && Number(m[1]) <= selfWrite, `wbytes 없는 io.stat 은 출처가 아니다 · 없는 pid 는 0 으로 · 자기 pid 의 write_bytes(${selfWrite}) 를 넘지 않는다: ${m[1]}`);
});

t("G2 freeze · thaw — 그 scope 의 cgroup.freeze 만 1 · 0 으로 쓴다", () => {
  assert.equal(run("freeze", "run-u1.scope").code, 0);
  assert.equal(fs.readFileSync(path.join(slice, "run-u1.scope", "cgroup.freeze"), "utf8").trim(), "1");
  assert.equal(fs.readFileSync(path.join(slice, "run-u2.scope", "cgroup.freeze"), "utf8").trim(), "0", "다른 scope 는 그대로");
  assert.equal(run("thaw", "run-u1.scope").code, 0);
  assert.equal(fs.readFileSync(path.join(slice, "run-u1.scope", "cgroup.freeze"), "utf8").trim(), "0");
});

t("G2b kill — cgroup.kill 이 있으면 그것을 쓰고, 없으면(커널 5.14 미만) scope 프로세스마다 SIGKILL", () => {
  scope("run-k1.scope", { "cgroup.procs": "", "cgroup.freeze": "1\n", "cgroup.kill": "" });
  assert.equal(run("kill", "run-k1.scope").code, 0);
  assert.equal(fs.readFileSync(path.join(slice, "run-k1.scope", "cgroup.kill"), "utf8").trim(), "1");
  const child = spawnSync("bash", ["-c", "sleep 300 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" });
  const pid = Number(child.stdout.trim());
  assert.ok(pid > 0);
  scope("run-k2.scope", { "cgroup.procs": `${pid}\n`, "cgroup.freeze": "1\n" });
  assert.equal(run("kill", "run-k2.scope").code, 0);
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) { try { process.kill(pid, 0); spawnSync("sleep", ["0.1"]); } catch { alive = false; } }
  assert.equal(alive, false, "SIGKILL 로 끝났어야 한다");
});

t("G3 슬라이스 밖은 가리킬 수 없다 — 경로 문자 · .. · scope 가 아닌 이름 · 없는 scope · 링크로 밖을 가리키는 scope", () => {
  for (const verb of ["freeze", "kill"]) for (const bad of ["../../system.slice/docker-db.scope", "..scope", "a/b.scope", "lively-gateway@blue.service", "run-none.scope", "run-link.scope", ""]) {
    const r = run(verb, bad);
    assert.equal(r.code, 2, `거부해야 한다: ${verb} '${bad}' (${r.err})`);
  }
  assert.equal(fs.readFileSync(path.join(outside, "cgroup.freeze"), "utf8").trim(), "0", "DB 컨테이너 scope 는 건드리지 않았다");
});

t("G4 모르는 명령 · 인자 개수가 틀리면 거부", () => {
  assert.equal(run().code, 2);
  assert.equal(run("explode", "run-u1.scope").code, 2);
  assert.equal(run("freeze").code, 2);
  assert.equal(run("freeze", "run-u1.scope", "extra").code, 2);
  assert.equal(run("io", "extra").code, 2);
});

t("G5 limit — 준 칸만 systemd 에 넘긴다. «-» 는 건드리지 않고 infinity 는 상한을 푼다", () => {
  const props = (...args) => { fs.rmSync(asked, { force: true }); const r = run("limit", "run-u1.scope", ...args); assert.equal(r.code, 0, r.err); return fs.readFileSync(asked, "utf8").trim().split("\n"); };
  assert.deepEqual(props("-", "4096M", "-"), ["set-property", "--runtime", "run-u1.scope", "MemoryMax=4096M"]);
  assert.deepEqual(props("900M", "infinity", "150%"), ["set-property", "--runtime", "run-u1.scope", "MemoryHigh=900M", "MemoryMax=infinity", "CPUQuota=150%"]);
  assert.deepEqual(props("-", "-", "infinity"), ["set-property", "--runtime", "run-u1.scope", "CPUQuota="]);
});

t("G6 limit — 다른 속성 · 형식 밖의 값 · 슬라이스 밖의 대상은 systemd 에 닿지 않는다", () => {
  fs.rmSync(asked, { force: true });
  for (const args of [["run-u1.scope", "-", "-", "-"], ["run-u1.scope", "0M", "-", "-"], ["run-u1.scope", "-", "4096", "-"], ["run-u1.scope", "-", "4G ExecStart=x", "-"],
    ["run-u1.scope", "-", "-", "150"], ["run-u1.scope", "-", "-", "0%"], ["run-u1.scope", "-", "-"], ["../../system.slice/docker-db.scope", "-", "64M", "-"], ["run-link.scope", "-", "64M", "-"], ["run-none.scope", "-", "64M", "-"]]) {
    assert.equal(run("limit", ...args).code, 2, args.join(" "));
  }
  assert.equal(fs.existsSync(asked), false);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed`);
