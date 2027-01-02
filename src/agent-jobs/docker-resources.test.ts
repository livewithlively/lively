import assert from "node:assert/strict";
import { test } from "node:test";
import { dockerJobResources, type DockerCapDeps } from "./docker-resources.js";

const MiB = 1048576, sid = "job-7-0123abcd", name = `lvly-${sid}`;
/** docker CLI와 그 컨테이너의 cgroup을 흉내 낸다. */
function box(o: { free?: number; max?: number; used?: number; pid?: string; at?: string | null } = {}) {
  const f: Record<string, string> = { "memory.max": String((o.max ?? 1024) * MiB), "memory.high": "max", "cpu.max": "max 100000", "cpu.stat": "usage_usec 0", "memory.events": "oom_kill 0" };
  const use = (mb: number) => { f["memory.current"] = String(mb * MiB); f["memory.stat"] = "active_file 0\ninactive_file 0"; };
  use(o.used ?? 200);
  const calls: string[] = [];
  const d: DockerCapDeps = {
    totalMb: () => 4096, availableMb: async () => o.free ?? 3072,
    cgroupOf: async () => o.at === undefined ? "/system.slice/docker-abc.scope" : o.at,
    read: async (path) => { assert.match(path, /^\/sys\/fs\/cgroup\/system\.slice\/docker-abc\.scope\//); return f[path.split("/").pop()!] ?? null; },
    docker: async (args) => {
      if (args[0] === "inspect") return `${o.pid ?? "4242"}\n`;
      calls.push(args.filter((a) => a !== name).join(" "));
      assert.equal(args.at(-1), name, "이 작업의 컨테이너에만 닿는다");
      if (args[0] !== "update") return "";
      const at = (k: string) => args.includes(k) ? args[args.indexOf(k) + 1] : undefined;
      if (at("--memory")) { assert.equal(at("--memory"), at("--memory-swap")); f["memory.max"] = String(parseInt(at("--memory")!) * MiB); }
      if (at("--cpus")) f["cpu.max"] = `${Math.round(Number(at("--cpus")) * 100000)} 100000`;
      return "";
    },
  };
  const act = async (q: { action: "resize" | "release"; cpus?: number; memMb?: number }) =>
    dockerJobResources(sid, { ...q, version: String((await dockerJobResources(sid, { action: "inspect" }, 1024, d)).version) }, 1024, d);
  return { d, f, use, calls, act };
}

test("도커로 도는 작업도 같은 컨테이너에서 늘리고, 반환하면 작업 정책의 상한으로 돌아간다", async () => {
  const b = box();
  const up = await b.act({ action: "resize", cpus: 0.5, memMb: 1100 });
  assert.deepEqual([up.status, up.cpus, up.memMb, up.appliesAt], ["applied", 0.5, 1100, "now"]);
  assert.deepEqual(b.calls, ["update --memory 1100m --memory-swap 1100m --cpus 0.5"]);
  b.calls.length = 0;
  const back = await b.act({ action: "release" });
  assert.deepEqual([back.status, back.cpus, back.memMb], ["applied", null, 1024], "작업이 자기 상한을 풀 수 없다");
  assert.deepEqual([b.calls[0], b.calls.at(-1)], ["pause", "unpause"], "낮추는 동안만 멈춘다");
  assert.equal((await b.act({ action: "resize", memMb: 2049 })).reason, "memory-ceiling");
});

test("호스트 여유 메모리가 부족하면 도커 상한을 바꾸지 않는다", async () => {
  const b = box({ free: 1200 });
  const up = await b.act({ action: "resize", memMb: 1100 });
  assert.deepEqual([up.status, up.reason, b.calls], ["capacity", "node-memory", []]);
});

test("멈춰 둔 사이에 더 쓰고 있으면 상한을 두고 다시 돌린다", async () => {
  const b = box({ max: 2048 });
  const docker = b.d.docker; b.d.docker = async (args) => { if (args[0] === "pause") b.use(1500); return docker(args); };
  const r = await b.act({ action: "resize", memMb: 1024 });
  assert.deepEqual([r.status, r.reason, b.calls, b.f["memory.max"]], ["restart-required", "memory-in-use", ["pause", "unpause"], String(2048 * MiB)]);
});

test("끝난 작업과 이 컴퓨터에서 읽을 수 없는 컨테이너를 구분해 답한다", async () => {
  const q = { action: "inspect" as const };
  assert.equal((await dockerJobResources(sid, q, 0, box({ pid: "" }).d)).reason, "session-not-running");
  assert.equal((await dockerJobResources(sid, q, 0, { ...box().d, docker: async () => { throw Object.assign(Error("x"), { stderr: "Error: No such object: lvly-job" }); } })).reason, "session-not-running");
  assert.equal((await dockerJobResources(sid, q, 0, box({ at: null }).d)).status, "unsupported");
  await assert.rejects(dockerJobResources(sid, q, 0, { ...box().d, docker: async () => { throw Error("permission denied"); } }));
  await assert.rejects(dockerJobResources("box-me-1", q, 0, box().d), /작업 세션 id/);
});
