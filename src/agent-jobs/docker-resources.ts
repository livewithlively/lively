// 셀프호스팅에서 도커로 도는 작업의 CPU·메모리 조절(#6705). 컨테이너를 다시 띄우지 않고 docker update로 상한만 바꾼다.
//  사용량과 실제 상한은 이 컴퓨터의 cgroup에서 읽는다. 도커가 다른 컴퓨터(맥의 가상머신 등)에서 돌면 읽을 수 없으므로 지원하지 않는다고 답한다.
import fsp from "node:fs/promises";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { memAvailableMb, memTotalMb } from "../ops/host-mem.js";
import { cgroupOf } from "../ops/process-usage.js";
import { cappedResources, type CapIo, type ResourceReport, type ResourceRequest } from "../terminal/local-resources.js";
import { dockerMemoryMb, jobContainerName } from "./launch-docker.js";

const execFileAsync = promisify(execFile);
export interface DockerCapDeps {
  availableMb(): Promise<number>;
  totalMb(): number;
  docker(args: string[]): Promise<string>;
  cgroupOf(pid: number): Promise<string | null>;
  read(path: string): Promise<string | null>;
}
const live: DockerCapDeps = {
  availableMb: memAvailableMb, totalMb: memTotalMb,
  docker: async (args) => (await execFileAsync(process.env.LIVELY_DOCKER_BIN?.trim() || "docker", args, { timeout: 15_000, encoding: "utf8" })).stdout,
  cgroupOf,
  read: (path) => fsp.readFile(path, "utf8").then((s) => s.trim(), () => null),
};

/** 작업 컨테이너의 상한. 도커에는 스로틀선이 없어, 낮출 때는 잠깐 멈춰 둔 채 확인하고 바꾼다. */
export function dockerCapIo(name: string, cgroup: string, d: DockerCapDeps = live): CapIo {
  const cores = os.cpus().length;
  return {
    read: (file) => d.read(`/sys/fs/cgroup${cgroup}/${file}`),
    limit: async (w) => {
      const args: string[] = [];
      // 스왑을 쓰지 않게 두 값을 늘 같게 둔다(launch-docker.ts의 기동 인자와 같다).
      if (w.maxMb != null) args.push("--memory", `${w.maxMb}m`, "--memory-swap", `${w.maxMb}m`);
      // docker update는 «상한 없음»으로 되돌리지 못한다. 모든 코어를 허용하면 같다.
      if (w.cpus !== undefined) args.push("--cpus", String(w.cpus ?? cores));
      if (args.length) await d.docker(["update", ...args, name]);
    },
    squeeze: async () => { await d.docker(["pause", name]); return async () => { await d.docker(["unpause", name]).catch(() => d.docker(["unpause", name])); }; },
    availableMb: d.availableMb, cores, totalMb: d.totalMb(), wait: (ms) => new Promise((done) => { setTimeout(done, ms); }),
  };
}

/** 도커로 도는 작업 하나. jobMemoryMb는 작업 정책의 메모리 상한(0은 상한 없음)이다. */
export async function dockerJobResources(sessionId: string, q: ResourceRequest, jobMemoryMb: number, d: DockerCapDeps = live): Promise<ResourceReport> {
  const name = jobContainerName(sessionId);
  let pid: number;
  try { pid = Number((await d.docker(["inspect", "--format", "{{if .State.Running}}{{.State.Pid}}{{end}}", name])).trim()); }
  catch (e) {
    if (/No such (object|container)/i.test(String((e as { stderr?: string }).stderr ?? (e as Error).message))) return { status: "unavailable", reason: "session-not-running" };
    throw e;
  }
  if (!(pid > 0)) return { status: "unavailable", reason: "session-not-running" };
  const at = await d.cgroupOf(pid);
  if (!at || at === "/") return { status: "unsupported", reason: "container-limits-unreadable" };
  return cappedResources(name, { ...q, policy: { highMb: 0, maxMb: dockerMemoryMb(jobMemoryMb, d.totalMb()) } }, dockerCapIo(name, at, d));
}
