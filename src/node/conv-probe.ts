// 기록만 남은 대화를 **원래 컴퓨터에서** 이어 열기 전에, 그 컴퓨터만 답할 수 있는 사실 넷을 잰다 (#6089).
//
// ── 왜 노드가 답하나 ─────────────────────────────────────────────────────────
//  상민님 신고(2026-12-11): 맥미니 터미널에서 연 Claude 세션이 사이드바에 «기록만 남은 세션» 으로 뜨고, [이어서 대화하기]를
//   누르면 맥미니가 아니라 **중앙에 대화 없는 새 세션**이 열렸다. 원본 대화 파일은 맥미니에 그대로 있었다.
//  게이트웨이는 그 PC 의 홈 · 작업 루트(roots() 는 그 PC 의 env · 홈에서 나온다) · 하네스 설정 폴더 · 실행 중인 프로세스를 모른다.
//   그래서 «거기서 열 수 있나» 의 재료는 그 PC 가 잰다. 열지 말지는 게이트웨이가 정한다(F7 — 여기는 사실만 돌려준다).
//
// ── 재는 것 ─────────────────────────────────────────────────────────────────
//  ① present  — 그 대화 파일이 그 사람의 하네스 자리에 있나(claude: `<설정 폴더>/projects/<폴더 규약 이름>/<대화 id>.jsonl`).
//  ② running  — 지금 그 대화를 쥐고 도는 하네스 프로세스가 있나. Claude Code 는 대화형 프로세스마다 `<설정 폴더>/sessions/<pid>.json`
//               에 `{ pid, sessionId, procStart }` 를 적고 끝날 때 지운다(2.1.345 실측). 같은 대화를 두 프로세스가 이으면 한 파일에
//               두 갈래가 섞인다 — 신고 당시 원본은 실제로 맥미니 터미널에서 돌고 있었다(pid 32996 · status busy).
//  ③ coord    — 그 폴더를 이 PC 가 세션 좌표(루트 + 하위 경로)로 말할 수 있나. 세션은 좌표로만 열린다(createSession 이
//               resolveRootPath 로 푼다). 루트 밖(예: ~/Desktop)이면 null — 게이트웨이가 «그 컴퓨터 터미널에서 이어 달라» 고 말한다.
//  ④ dirExists — 그 폴더가 지금 있나. 없으면 createSession 이 빈 폴더를 새로 만든다 — 지워진 자리에 몰래 세우지 않는다.
//
// ⚠ «모르면 모른다» 다: 규약을 모르는 하네스(claude 밖)는 present=null 로 답한다. 게이트웨이는 null 을 «있다» 로 읽지 않는다.
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { RESUME_ID_RE, roots } from "../terminal/catalog.js";
import { rootRelOf } from "../terminal/profiles.js";
import { forkCopyDest } from "../terminal/session-fork.js";
import { forkHomes } from "../terminal/session-fork-copy.js";

export interface ConvProbeReply {
  ok: true;
  /** 대화 파일이 그 사람의 하네스 자리에 있나 — null = 이 하네스는 규약을 몰라 못 본다(«있다» 로 읽지 않는다) */
  present: boolean | null;
  /** 지금 이 대화를 쥐고 도는 하네스 프로세스 — 없으면 null */
  running: { pid: number } | null;
  /** 그 폴더의 세션 좌표 — 이 PC 가 세션을 열 수 있는 루트 밖이면 null */
  coord: { rootKey: string; subpath: string } | null;
  /** 그 폴더가 지금 있나 */
  dirExists: boolean;
}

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

function psStart(pid: number): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, TZ: "UTC", LC_ALL: "C" }, timeout: 3000 }, (err, out) => {
      resolve(err ? null : String(out || "").trim() || null);
    });
  });
}

/**
 * 이 대화를 지금 쥐고 도는 Claude Code 프로세스 — `<설정 폴더>/sessions/*.json` 중 sessionId 가 같고 살아 있는 것.
 *  폴더가 없거나 못 읽으면 null(모른다 = 막지 않는다 — 그 판의 Claude Code 가 이 기록을 안 남길 수 있다).
 */
export async function runningClaude(
  claudeRoot: string, convId: string,
  deps: { alive?: (pid: number) => boolean; readStart?: (pid: number) => Promise<string | null> } = {},
): Promise<{ pid: number } | null> {
  const dir = path.join(claudeRoot, "sessions");
  let names: string[];
  try { names = (await fsp.readdir(dir)).filter((n) => n.endsWith(".json")); }
  catch { return null; }
  const alive = deps.alive ?? pidAlive;
  for (const name of names) {
    let rec: { pid?: unknown; sessionId?: unknown; procStart?: unknown };
    try { rec = JSON.parse(await fsp.readFile(path.join(dir, name), "utf8")); }
    catch { continue; }                                   // 쓰는 중이거나 깨진 기록 — 다른 줄로
    if (!rec || rec.sessionId !== convId) continue;
    const pid = Number(rec.pid);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    if (!alive(pid)) continue;                            // 남은 기록(비정상 종료) — 그 프로세스는 없다
    if (!(await sameProcess(pid, rec.procStart, deps.readStart))) continue;   // 그 pid 를 다른 프로세스가 쓴다
    return { pid };
  }
  return null;
}

export interface ProbeFacts {
  harness: string;
  convId: string;
  cwd: string;
  /** 그 사람의 하네스 설정 폴더 — createSession 이 그 사람 세션을 띄우는 규칙과 같아야 한다(forkHomes) */
  claudeRoot: string;
  /** 이 PC 의 세션 좌표 — 세션을 열 수 없는 루트(앱 폴더)는 null 로 돌려줘야 한다 */
  coordOf: (abs: string) => Promise<{ rootKey: string; subpath: string } | null>;
  running?: (claudeRoot: string, convId: string) => Promise<{ pid: number } | null>;
}

/** 넷을 잰다(순수에 가깝다 — 파일 시스템 말고는 주입으로 받는다). 입력이 틀리면 던진다(게이트웨이가 보낸 봉투가 깨졌다). */
export async function probeConversationAt(f: ProbeFacts): Promise<ConvProbeReply> {
  if (!RESUME_ID_RE.test(f.convId)) throw new Error("대화 확인: 대화 id 형식이 잘못되었습니다");
  if (!f.cwd || !path.isAbsolute(f.cwd)) throw new Error("대화 확인: 작업 폴더는 절대 경로여야 합니다");
  const cwd = path.resolve(f.cwd);
  const dirExists = await fsp.stat(cwd).then((s) => s.isDirectory()).catch(() => false);
  const coord = await f.coordOf(cwd).catch(() => null);
  if (f.harness !== "claude") return { ok: true, present: null, running: null, coord, dirExists };
  //  규약이 그 폴더를 정확히 못 짚으면(200자 초과) 파일 자리를 모른다 — «없다» 가 아니라 «모른다» 다.
  const file = forkCopyDest({ harness: "claude", convId: f.convId, cwd, claudeRoot: f.claudeRoot, codexHome: "" });
  const present = file ? await fsp.stat(file).then((s) => s.isFile() && s.size > 0).catch(() => false) : null;
  const running = await (f.running ?? runningClaude)(f.claudeRoot, f.convId).catch(() => null);
  return { ok: true, present, running, coord, dirExists };
}

/** 이 PC 의 세션 좌표 — rootRelOf(resolveRootPath 의 역함수)에 «세션을 열 수 있는 루트» 거르기를 더한다. */
async function sessionCoordOf(user: LivelyUser, abs: string): Promise<{ rootKey: string; subpath: string } | null> {
  const c = await rootRelOf(user, abs);
  if (!c) return null;
  const root = roots().find((r) => r.key === c.root);
  if (!root || root.session === false) return null;
  return { rootKey: c.root, subpath: c.rel };
}

/**
 * convProbe op — 게이트웨이가 «이 대화를 여기서 이어 열어도 되나» 를 묻는다.
 *  args: { user, harness, cwd(그 대화가 열렸던 절대 경로), convId, hostProfile(게이트웨이가 정한 — 세션을 띄울 때와 같은 값) }
 *  ⚠ 노드는 격리 OS 계정이 없다(격리는 리눅스 중앙 박스 전용) — 하네스 자리는 forkHomes(user, null, hostProfile) 로 정한다.
 */
export async function runConvProbe(user: LivelyUser, a: Record<string, unknown>): Promise<ConvProbeReply> {
  const { claudeRoot } = forkHomes(user, null, a.hostProfile === true);
  return probeConversationAt({
    harness: String(a.harness || ""), convId: String(a.convId || ""), cwd: String(a.cwd || ""),
    claudeRoot, coordOf: (abs) => sessionCoordOf(user, abs),
  });
}
