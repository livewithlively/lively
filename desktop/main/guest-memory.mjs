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
 *  세션 실행 중에 가상 머신을 줄이려고 다시 켜면 작업이 끊긴다. 다음에 켤 때 새로 판단한다. */
export function startupMemoryMb(requested, host) {
  if (!host) return requested;
  let limit = host.pressure ? requested / 2 : requested;
  if (Number.isFinite(host.availableMb) && host.availableMb >= 0) limit = Math.min(limit, host.availableMb - 2048);
  return Math.min(requested, Math.max(3072, Math.floor(limit / 1024) * 1024));
}
