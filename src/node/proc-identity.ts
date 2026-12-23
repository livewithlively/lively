// 프로세스가 살아 있나, 그때 그 프로세스인가. 다른 모듈을 끌어오지 않는다 — 임대 감시(lease-guard)가 이 파일로 따로 묶여 돈다(#6704).
import { execFile } from "node:child_process";

/** 프로세스가 살아 있나 — 신호 0 은 보내지 않고 존재만 묻는다. 권한이 없다(EPERM)는 «있다» 다. */
export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException)?.code === "EPERM"; }
}

const squash = (s: string): string => s.trim().replace(/\s+/g, " ");

/** ps 의 시작 시각은 초 단위다 — 이만큼 안쪽이면 같은 순간으로 본다. */
const START_TOLERANCE_MS = 2_000;

/**
 * 시작 시각 글자 → 그 순간(ms). 시간대 표시가 없으면 **UTC 로 읽는다** — ps 를 TZ=UTC 로 재고(psStart), Claude Code 도 그 꼴
 *  («Fri Dec 11 06:53:53 2026», 2.1.345 실측 — 같은 pid 의 `TZ=UTC ps -o lstart` 와 글자까지 같았다)로 적는다. 못 읽으면 null.
 */
export function startInstant(s: string): number | null {
  const t = squash(String(s || ""));
  if (!t) return null;
  const zoned = /(?:Z|[+-]\d{2}:?\d{2}|\bGMT|\bUTC)$/i.test(t);
  const ms = Date.parse(zoned ? t : `${t} GMT`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 그 pid 가 **그때 그 프로세스**인가 — Claude Code 가 적어 둔 시작 시각(procStart)과 지금 그 pid 의 시작 시각을 견준다.
 *  왜: 하네스가 비정상으로 끝나면 `sessions/<pid>.json` 이 남고, 재부팅 뒤 그 pid 를 다른 프로세스가 쓸 수 있다. 그러면 «열려 있다» 가
 *   거짓이 되어 사람은 끝내 이어 열지 못한다.
 *  ⚠ «다른 프로세스» 는 **확실할 때만** 말한다 — 두 시각을 다 읽었고 2초 넘게 다를 때. 못 재면(ps 없음 · Windows · 값 없음)이나
 *   꼴을 모르면(Claude Code 가 형식을 바꿨다) 같은 프로세스로 본다. 이 판정의 틀린 쪽은 «한 번 더 막는다» 이고, 반대쪽(두 곳에서
 *   같은 대화)은 대화 파일을 망가뜨린다(격리 리뷰 지적 — 글자만 견주면 형식이 바뀌는 날 모든 대화가 «안 열려 있다» 가 된다).
 */
export async function sameProcess(pid: number, procStart: unknown, readStart: (pid: number) => Promise<string | null> = psStart): Promise<boolean> {
  if (typeof procStart !== "string" || !procStart.trim()) return true;
  const now = await readStart(pid).catch(() => null);
  if (!now) return true;
  if (squash(now) === squash(procStart)) return true;
  const a = startInstant(now);
  const b = startInstant(procStart);
  if (a === null || b === null) return true;
  return Math.abs(a - b) <= START_TOLERANCE_MS;
}

export function psStart(pid: number): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, TZ: "UTC", LC_ALL: "C" }, timeout: 3000 }, (err, out) => {
      resolve(err ? null : String(out || "").trim() || null);
    });
  });
}
