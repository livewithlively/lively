// 수집 자식을 띄울 메모리가 남았나(#6921).
//  게이트웨이 자식으로 도는 수집은 게이트웨이와 메모리 상한(cgroup)을 나눠 쓴다. 같은 주기의 수집이 한꺼번에 뜨면 상한을 넘고,
//  커널이 그 묶음을 죽이면 systemd 가 게이트웨이까지 다시 세운다(2026-12-29 QA: 2GB 상한, 네 시간 동안 약 40번).
//  그래서 남은 만큼만 띄우고 나머지는 차례를 기다린다. 상한이 없는 곳(맥 · 상한 없는 컨테이너)은 전과 같다.
import { readFile } from "node:fs/promises";

/** 자식 하나의 몫. 실측 200~330MB. */
export const CHILD_NEED = 350 * 1024 * 1024;
/** 막 띄운 자식은 이 동안 아직 제 몫을 다 쓰지 않은 것으로 보고 따로 뺀다. */
export const SETTLE_MS = 20_000;

/** 남은 메모리(바이트). 비울 수 있는 파일 캐시는 쓴 것으로 치지 않는다. 상한이 없거나 못 읽으면 null. */
export function freeBytes(max: string | null, current: string | null, stat: string | null): number | null {
  const m = Number(max?.trim()), c = Number(current?.trim());
  if (!max?.trim() || !current?.trim() || !Number.isFinite(m) || !Number.isFinite(c)) return null;   // "max" = 상한 없음
  const cache = Number(/^inactive_file (\d+)$/m.exec(stat ?? "")?.[1] ?? 0);
  return m - Math.max(0, c - cache);
}

export async function readFreeBytes(read: (p: string) => Promise<string | null> = (p) => readFile(p, "utf8").catch(() => null)): Promise<number | null> {
  const own = /^0::(\/.*)$/m.exec(await read("/proc/self/cgroup") ?? "")?.[1];
  if (own === undefined) return null;
  const dir = `/sys/fs/cgroup${own === "/" ? "" : own}`;
  const [max, current, stat] = await Promise.all(["memory.max", "memory.current", "memory.stat"].map((f) => read(`${dir}/${f}`)));
  return freeBytes(max, current, stat);
}

export interface RoomDeps { free(): Promise<number | null>; now(): number; sleep(ms: number): Promise<void> }
const real: RoomDeps = { free: () => readFreeBytes(), now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** 자리를 하나씩 내주는 문. 먼저 온 수집이 먼저 받는다 — 늘 같은 수집만 밀리지 않게. */
export function childRoom(d: RoomDeps = real) {
  const held = new Map<symbol, number>();
  let line: Promise<unknown> = Promise.resolve();
  const fits = async (): Promise<boolean> => {
    if (!held.size) return true;   // 도는 수집이 없으면 기다려도 나아지지 않는다
    const free = await d.free();
    if (free === null) return true;
    const fresh = [...held.values()].filter((t) => d.now() - t < SETTLE_MS).length;
    return free >= CHILD_NEED * (fresh + 1);
  };
  /** 자리를 받으면 돌려주는 함수, waitMs 안에 못 받으면 null. */
  return async (waitMs: number): Promise<(() => void) | null> => {
    const until = d.now() + waitMs;
    const turn = line.then(async () => {
      while (!(await fits())) {
        if (d.now() >= until) return null;
        await d.sleep(Math.min(2_000, Math.max(1, until - d.now())));
      }
      const key = Symbol(); held.set(key, d.now());
      return () => { held.delete(key); };
    });
    line = turn.catch(() => undefined);
    return await turn;
  };
}
export const takeChildRoom = childRoom();
