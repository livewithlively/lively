// 맥의 남은 물리 메모리에는 금방 돌려받을 수 있는 캐시가 빠진다. 운영체제가 판단한 압박 단계만 쓴다.
// 윈도우의 os.freemem()은 대기 목록을 포함한 사용 가능 메모리다. 실행기는 켤 때 전체 용량을 확보한다.
import { execFile } from "node:child_process";
import { freemem, totalmem } from "node:os";
import { promisify } from "node:util";

const sysctl = promisify(execFile);
export async function readHostMemory({ platform = process.platform, run = sysctl, free = freemem, total = totalmem } = {}) {
  if (platform === "darwin") {
    const { stdout } = await run("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { timeout: 1500 });
    const level = stdout.trim();
    if (level === "1") return { pressure: false };
    if (level === "2" || level === "4") return { pressure: true };
  }
  if (platform === "win32") {
    const availableMb = free() / 2 ** 20, totalMb = total() / 2 ** 20;
    if (Number.isFinite(availableMb) && Number.isFinite(totalMb) && totalMb > 0 && availableMb >= 0 && availableMb <= totalMb) {
      const threshold = Math.min(2048, Math.max(1024, totalMb / 10));
      return { pressure: availableMb <= threshold, availableMb };
    }
  }
  return null;
}

/** 기본값으로 켤 때만 이번 실행을 줄인다. 맥의 압박이 높으면 절반, 윈도우는 최소 3GiB 안에서 다른 앱에 2GiB를 남기도록 한다.
 *  이 상한은 다음에 켤 때 새로 판단한다. 실행 중에도 상한 안에서 빈 메모리는 돌려줄 수 있다. */
export function startupMemoryMb(requested, host) {
  if (!host) return requested;
  let limit = host.pressure ? requested / 2 : requested;
  if (Number.isFinite(host.availableMb) && host.availableMb >= 0) limit = Math.min(limit, host.availableMb - 2048);
  return Math.min(requested, Math.max(3072, Math.floor(limit / 1024) * 1024));
}

/**
 * 맥 실행기 하나의 관측 기록. 리눅스에서 여유가 늘어난 양만 돌려준다.
 * 처음부터 비었던 곳까지 회수하려 들면 오히려 그 메모리에 처음으로 쓰게 된다.
 * 20초마다 오는 상태를 쓰고, 쉬다 돌아온 뒤에는 새로 잰다.
 */
export function memoryReclaimer(capacityMb) {
  let low, last, lastReturn;
  return (mem, at) => {
    const total = mem?.total, free = mem?.available;
    if (!Number.isSafeInteger(capacityMb) || !Number.isSafeInteger(total) || total <= 0 || total > capacityMb ||
        !Number.isSafeInteger(free) || free < 0 || free > total || !Number.isSafeInteger(at)) {
      low = last = undefined;
      return 0;
    }
    if (last == null || at - last > 45_000 || at <= last) {
      low = free;
      lastReturn = undefined;
    }
    last = at;
    // 반환 도중 일시적으로 작아진 여유를 새 사용량으로 세지 않는다.
    if (lastReturn != null && at - lastReturn < 10_000) return 0;
    low = Math.min(low, free);
    // 다음 할당을 위해 1GiB 이상 남긴다. 짧은 시간에 너무 많은 쪽을 옮기지 않는다.
    const spare = Math.max(1024, Math.ceil(total / 5));
    const mb = Math.floor(Math.min(free - low, free - spare, total / 3, 1024) / 128) * 128;
    if (mb < 256) return 0;
    // 한 번에 보내지 못한 양은 다음 관측 때 아직 비어 있는 만큼만 보낸다.
    low += mb;
    lastReturn = at;
    return mb;
  };
}
