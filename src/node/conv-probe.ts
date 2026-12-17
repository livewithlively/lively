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
// ⚠ «모르면 모른다» 다: 규약을 모르는 하네스는 present=null 로 답한다. 게이트웨이는 null 을 «있다» 로 읽지 않는다.
//
// ── #6101 Codex · Cursor (상민님 2026-12-11 «b만 지금 ㄱ») ────────────────────────
//  · Codex  — 대화 파일은 `<codex 홈>/sessions/YYYY/MM/DD/rollout-<시각>-<대화 id>.jsonl`(0.172 실측). 폴더는 그 첫 줄
//             session_meta 의 payload.cwd. 실행 중인 codex(터미널 · app-server)는 그 파일을 **열어 둔다**(맥미니 실측: codex
//             프로세스마다 rollout 1~2개를 쥐고 있었다) — 그래서 «지금 열려 있나» 는 그 파일을 쥔 프로세스(lsof)로 잰다.
//  · Cursor — 대화 상태는 `~/.cursor/chats/<해시>/<대화 id>/{meta.json, store.db}`. meta.json 에 cwd 가 있다(대화 파일
//             `projects/<폴더 이름>/agent-transcripts/…` 에는 폴더가 없다). 도는 동안 store.db(sqlite)를 쥔다.
//             ⚠ #6101 때 카탈로그의 실행 파일 이름이 `agent` 였고, Grok 설치기가 `~/.local/bin/agent` 를 제 것으로 덮는다(맥미니
//             실측: `agent --version` → `grok 1.0.60`). #6120 에서 이름을 `cursor-agent` 로 바꿨다(catalog CURSOR_BIN). 그래도
//             그 실행 파일이 정말 Cursor 인지 판 표시로 한 번 더 잰다(harnessReady).
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { CURSOR_BIN, HARNESSES, RESUME_ID_RE, roots } from "../terminal/catalog.js";
import { rootRelOf } from "../terminal/profiles.js";
import { forkCopyDest } from "../terminal/session-fork.js";
import { forkHomes } from "../terminal/session-fork-copy.js";

export interface ConvProbeReply {
  ok: true;
  /** 대화 파일이 그 사람의 하네스 자리에 있나 — null = 이 하네스는 규약을 몰라 못 본다(«있다» 로 읽지 않는다) */
  present: boolean | null;
  /** 지금 이 대화를 쥐고 도는 하네스 프로세스 — 없으면 null(name 은 #6101 — 파일을 쥔 프로세스의 명령 이름)
   *  box 는 #6123 — 그 프로세스가 도는 라이블리 세션(박스) id(그 프로세스 env 의 LIVELY_SESSION_ID). 게이트웨이가 «열려 있어요» 로 막는 대신
   *  그 세션을 열게 한다. 라이블리 밖(사람이 터미널에서 직접 연 것)이거나 env 를 못 읽으면 없다. */
  running: { pid: number; name?: string; box?: string } | null;
  /** #6101 — «열려 있나» 를 재지 못했다(Windows · lsof 도 /proc 도 없음). running 이 null 이어도 «안 열려 있다» 가 아니다 */
  runningUnknown?: boolean;
  /** 그 폴더의 세션 좌표 — 이 PC 가 세션을 열 수 있는 루트 밖이면 null */
  coord: { rootKey: string; subpath: string } | null;
  /** 그 폴더가 지금 있나 */
  dirExists: boolean;
  /**
   * #6101 — 이 PC 가 쓴 그 대화의 폴더. 게이트웨이가 폴더를 몰라 비워 보냈으면 이 PC 가 찾은 값이다
   *  (Cursor 는 대화 파일에 폴더를 안 적고 `chats/<해시>/<대화 id>/meta.json` 에 적는다 · Codex 는 대화 파일 첫 줄). 못 찾으면 null.
   */
  cwd?: string | null;
  /** #6101 — 이 PC 에서 그 하네스를 실제로 띄울 수 있나. false = 명령이 없거나 띄우면 다른 프로그램이 뜬다 · null = 모른다 */
  harnessReady?: boolean | null;
  /** harnessReady 가 false 일 때 사람에게 보일 까닭 */
  harnessNote?: string | null;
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

export interface Holder { pid: number; name: string }

/** 라이블리 세션(박스) id 꼴 — org/auth/agent-identity SESSION_ID_RE 와 같다(노드 번들은 게이트웨이 코드를 끌어오지 않는다). */
const BOX_ID_RE = /^box-[a-z0-9-]+-[a-f0-9]{8}$/;

/**
 * #6123 — 프로세스 env 원문(리눅스 /proc/<pid>/environ 의 NUL 구분 · 맥 `ps -E -ww` 의 공백 구분)에서 LIVELY_SESSION_ID 를 꺼낸다.
 *  라이블리가 띄운 세션의 하네스는 런처가 그 값을 env 로 준다(그 안에서 띄운 프로세스도 물려받는다). 꼴이 아니면 null.
 */
export function boxFromEnvText(text: string | null | undefined): string | null {
  const m = /(?:^|[\s\0])LIVELY_SESSION_ID=([^\s\0]+)/.exec(String(text || ""));
  return m && BOX_ID_RE.test(m[1]) ? m[1] : null;
}

/** 그 프로세스의 env 원문 — 같은 사용자 프로세스만 읽힌다(그 대화를 쥔 하네스도 같은 사용자다). 윈도우 · 못 읽으면 null. */
function procEnvText(pid: number): Promise<string | null> {
  if (process.platform === "linux") return fsp.readFile(`/proc/${pid}/environ`, "utf8").catch(() => null);
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("ps", ["-E", "-ww", "-o", "command=", "-p", String(pid)], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
      resolve(err ? null : String(out || ""));
    });
  });
}

/** #6123 — 그 프로세스가 도는 라이블리 세션 id(프로세스 env 의 LIVELY_SESSION_ID). 라이블리 밖이거나 못 읽으면 null. */
export async function boxOfPid(pid: number, read: (pid: number) => Promise<string | null> = procEnvText): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  return boxFromEnvText(await read(pid).catch(() => null));
}

/** 파일을 열어 둔다고 «그 대화가 열려 있다» 는 아닌 프로세스 — 색인·백업(맥 Spotlight 가 대화 파일을 잠깐 연다). 격리 리뷰 지적. */
const NOT_A_HARNESS = /^(mds|mds_stores|mdworker|mdworker_shared|backupd|fseventsd|mdsync|corespotlightd)$/;

/** 쥔 프로세스 목록에서 고른다 — 이 노드 자신과 색인·백업은 빼고 첫째. 아무도 없으면 null. */
export function pickHolder(list: readonly Holder[], self = process.pid): Holder | null {
  return list.find((h) => h.pid > 0 && h.pid !== self && !NOT_A_HARNESS.test(h.name)) ?? null;
}

/**
 * lsof `-Fpc` 출력 → [{pid, name}]. 줄마다 첫 글자가 칸 이름이다(p = pid · c = 명령 이름).
 *  lsof 는 아무도 안 쥐었으면 종료코드 1 에 출력이 없다(맥미니 실측) — 그건 «안 열려 있다» 다.
 */
export function parseLsofF(out: string): Holder[] {
  const list: Holder[] = [];
  for (const line of String(out || "").split("\n")) {
    if (line.startsWith("p")) { const pid = Number(line.slice(1)); if (Number.isSafeInteger(pid) && pid > 0) list.push({ pid, name: "" }); }
    else if (line.startsWith("c") && list.length) list[list.length - 1].name = line.slice(1).trim();
  }
  return list;
}

function lsofHolders(file: string): Promise<Holder[] | undefined> {
  return new Promise((resolve) => {
    execFile("lsof", ["-Fpc", "--", file], { timeout: 4000 }, (err, out) => {
      const list = parseLsofF(String(out || ""));
      if (list.length) return resolve(list);
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
      if (e && (e.code === "ENOENT" || e.killed)) return resolve(undefined);   // lsof 가 없다 · 시간 초과 — 못 쟀다
      resolve([]);
    });
  });
}

/** lsof 가 없는 리눅스 — /proc/<pid>/fd 링크로 잰다(같은 사용자 프로세스만 보인다 — 그 대화를 쥘 하네스도 같은 사용자다). */
async function procHolders(file: string): Promise<Holder[] | undefined> {
  const target = await fsp.realpath(file).catch(() => file);
  let pids: string[];
  try { pids = (await fsp.readdir("/proc")).filter((n) => /^\d+$/.test(n)); } catch { return undefined; }
  const list: Holder[] = [];
  for (const pid of pids) {
    const fds = await fsp.readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
    for (const fd of fds) {
      if ((await fsp.readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")) !== target) continue;
      list.push({ pid: Number(pid), name: (await fsp.readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim() });
      break;
    }
  }
  return list;
}

/**
 * 이 파일을 지금 쥐고 있는 프로세스 — {pid, name} · null(아무도 안 쥠) · undefined(못 잼: Windows · lsof 도 /proc 도 없음 · 시간 초과).
 *  macOS · 리눅스는 lsof, lsof 가 없는 리눅스(컨테이너 등)는 /proc 으로 잰다(격리 리뷰 지적 — 못 재면 «안 열려 있다» 로 뭉개지 않는다).
 */
export async function fileHolder(file: string): Promise<Holder | null | undefined> {
  if (process.platform === "win32") return undefined;
  const viaLsof = await lsofHolders(file);
  if (viaLsof) return pickHolder(viaLsof);
  if (process.platform === "linux") {
    const viaProc = await procHolders(file);
    if (viaProc) return pickHolder(viaProc);
  }
  return undefined;
}

const isNonEmptyFile = (file: string): Promise<boolean> => fsp.stat(file).then((s) => s.isFile() && s.size > 0).catch(() => false);
const lsDir = (dir: string): Promise<string[]> => fsp.readdir(dir).catch(() => [] as string[]);

/** Codex 대화 파일 이름 — `rollout-<YYYY-MM-DDTHH-MM-SS>-<대화 id>.jsonl`(0.172 실측). */
const ROLLOUT_NAME_RE = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;

/** Codex 대화 파일 — `<codex 홈>/sessions/YYYY/MM/DD/rollout-<시각>-<대화 id>.jsonl`. 날짜 칸을 다 돈다(한 PC 에 수백 개 수준). */
export async function findCodexRollout(codexHome: string, convId: string): Promise<string | null> {
  const root = path.join(codexHome, "sessions");
  for (const y of await lsDir(root)) {
    for (const m of await lsDir(path.join(root, y))) {
      for (const d of await lsDir(path.join(root, y, m))) {
        //  이름의 대화 id 칸이 **통째로** 같아야 한다 — 꼬리만 견주면 짧은 id 가 긴 id 의 끝과 맞는다(격리 리뷰 지적).
        const hit = (await lsDir(path.join(root, y, m, d))).find((n) => ROLLOUT_NAME_RE.exec(n)?.[1] === convId);
        if (hit) return path.join(root, y, m, d, hit);
      }
    }
  }
  return null;
}

/** Codex 대화 파일 첫 줄(session_meta)의 폴더. 첫 줄엔 지시문이 통째로 실려 길다 — 앞 1MB 안에서 줄을 끊어 읽는다. */
export async function codexRolloutCwd(file: string): Promise<string | null> {
  const fh = await fsp.open(file, "r").catch(() => null);
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(1024 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString("utf8");
    const nl = text.indexOf("\n");
    const o = JSON.parse(nl >= 0 ? text.slice(0, nl) : text) as { type?: unknown; payload?: { cwd?: unknown } };
    const cwd = o?.type === "session_meta" && typeof o.payload?.cwd === "string" ? o.payload.cwd.trim() : "";
    return cwd && path.isAbsolute(cwd) ? cwd : null;
  } catch { return null; }
  finally { await fh.close().catch(() => undefined); }
}

/** Cursor 대화 상태 — `<cursor 홈>/chats/<해시>/<대화 id>/`. meta.json 의 cwd · store.db 가 있어야 이어 열 대화가 있다. */
export async function findCursorChat(cursorHome: string, convId: string): Promise<{ dir: string; cwd: string | null; has: boolean } | null> {
  const root = path.join(cursorHome, "chats");
  for (const h of await lsDir(root)) {
    const dir = path.join(root, h, convId);
    let meta: { cwd?: unknown; hasConversation?: unknown } | null = null;
    try { meta = JSON.parse(await fsp.readFile(path.join(dir, "meta.json"), "utf8")); } catch { continue; }
    const cwd = typeof meta?.cwd === "string" && path.isAbsolute(meta.cwd) ? meta.cwd : null;
    return { dir, cwd, has: meta?.hasConversation !== false && (await isNonEmptyFile(path.join(dir, "store.db"))) };
  }
  return null;
}

/**
 * 이 PC 의 Cursor 실행 파일(catalog CURSOR_BIN = cursor-agent)이 정말 Cursor CLI 인가 — #6101 때는 그 이름이 Grok 이 덮는 `agent`
 *  였다(맥미니 실측: `grok 1.0.60`, #6120 에서 바꿈). 이름을 바꾼 뒤에도 판 표시로 한 번 더 본다.
 *  Cursor CLI 의 판 표시는 날짜 꼴(`2026.10.19-6bbf2c4` — harness-io/cursor.ts 머리말)이다. Grok 이면 false, 없으면 false,
 *  모르는 꼴이면 null(모른다 — 막지 않는다).
 */
let cursorReadyMemo: { at: number; v: { ready: boolean | null; note: string | null } } | null = null;
const CURSOR_READY_TTL_MS = 60_000;

export async function cursorBinReady(readVersion?: (bin: string) => Promise<string | null>): Promise<{ ready: boolean | null; note: string | null }> {
  //  실제 실행(주입 없음)은 1분 기억한다 — 기록에 컴퓨터가 없을 때 여러 대화를 연달아 물어도 `cursor-agent --version` 을 매번 띄우지 않게.
  if (!readVersion && cursorReadyMemo && Date.now() - cursorReadyMemo.at < CURSOR_READY_TTL_MS) return cursorReadyMemo.v;
  const v = await judgeCursorBin(readVersion);
  if (!readVersion) cursorReadyMemo = { at: Date.now(), v };
  return v;
}

async function judgeCursorBin(readVersion?: (bin: string) => Promise<string | null>): Promise<{ ready: boolean | null; note: string | null }> {
  const bin = HARNESSES.find((h) => h.key === "cursor")?.bin || CURSOR_BIN;
  const out = await (readVersion ?? binVersion)(bin);
  if (out === "") return { ready: false, note: `${bin} 명령이 없어요(Cursor CLI 가 설치돼 있지 않아요)` };
  if (out === null) return { ready: null, note: null };
  const first = out.split("\n")[0].trim().slice(0, 80);
  if (/^\d{4}\.\d{1,2}\.\d{1,2}/.test(first) || /cursor/i.test(first)) return { ready: true, note: null };
  if (/^grok\b/i.test(first)) return { ready: false, note: `${bin} 명령이 Cursor 가 아니라 «${first}» 를 띄워요` };
  return { ready: null, note: null };
}

/** 실행 파일의 판 표시. "" = 그 명령이 없다 · null = 못 잼(시간 초과 등). */
export function binVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: 5000, shell: process.platform === "win32" }, (err, out, errOut) => {
      const text = String(out || errOut || "").trim();
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
      if (e && e.code === "ENOENT") return resolve("");
      if (e && e.killed) return resolve(null);
      resolve(text || null);   // 돌았는데 아무것도 안 찍었으면 «모른다»
    });
  });
}

export interface ProbeFacts {
  harness: string;
  convId: string;
  /** 게이트웨이가 아는 그 대화의 폴더 — 모르면 ""(Codex · Cursor 는 이 PC 가 찾는다 · Claude 는 꼭 있어야 한다) */
  cwd: string;
  /** 그 사람의 하네스 설정 폴더 — createSession 이 그 사람 세션을 띄우는 규칙과 같아야 한다(forkHomes) */
  claudeRoot: string;
  codexHome?: string;
  cursorHome?: string;
  /** 이 PC 의 세션 좌표 — 세션을 열 수 없는 루트(앱 폴더)는 null 로 돌려줘야 한다 */
  coordOf: (abs: string) => Promise<{ rootKey: string; subpath: string } | null>;
  running?: (claudeRoot: string, convId: string) => Promise<{ pid: number } | null>;
  /** 파일을 쥔 프로세스(Codex · Cursor 의 실행 중 판정) — 기본 fileHolder. 시험은 pid 숫자만 줘도 된다 */
  holder?: (file: string) => Promise<Holder | number | null | undefined>;
  /** Cursor 실행 파일 판정 — 기본 cursorBinReady */
  cursorReady?: () => Promise<{ ready: boolean | null; note: string | null }>;
  /** #6123 — 그 프로세스가 도는 라이블리 세션 id — 기본 boxOfPid(프로세스 env). 시험은 주입한다 */
  boxOf?: (pid: number) => Promise<string | null>;
}

/** 잰다(순수에 가깝다 — 파일 시스템 말고는 주입으로 받는다). 입력이 틀리면 던진다(게이트웨이가 보낸 봉투가 깨졌다). */
export async function probeConversationAt(f: ProbeFacts): Promise<ConvProbeReply> {
  if (!RESUME_ID_RE.test(f.convId)) throw new Error("대화 확인: 대화 id 형식이 잘못되었습니다");
  if (f.cwd && !path.isAbsolute(f.cwd)) throw new Error("대화 확인: 작업 폴더는 절대 경로여야 합니다");
  //  #6163 — Claude 는 폴더가 없으면 대화 **파일** 자리를 모른다(present=null — «없다» 가 아니라 «모른다»). 그래도 «그 대화를 쥔 프로세스»
  //   (~/.claude/sessions/<pid>.json)는 잰다 — 복원 라우트가 노드의 절대 경로 없이 «아직 돌고 있나» 만 묻는다(routes restore · restore-held.ts).
  let cwd = f.cwd ? path.resolve(f.cwd) : "";
  let present: boolean | null = null;
  let running: { pid: number; name?: string; box?: string } | null = null;
  let runningUnknown = false;
  let harnessReady: boolean | null = null;
  let harnessNote: string | null = null;
  const held = async (file: string): Promise<{ pid: number; name?: string } | null> => {
    const h = await (f.holder ?? fileHolder)(file).catch(() => undefined);
    if (h === undefined) { runningUnknown = true; return null; }   // 못 쟀다 — 막지는 않되 «모른다» 를 알린다(게이트웨이가 경고를 싣는다)
    if (h === null) return null;
    return typeof h === "number" ? { pid: h } : { pid: h.pid, ...(h.name ? { name: h.name } : {}) };
  };
  if (f.harness === "claude") {
    //  규약이 그 폴더를 정확히 못 짚으면(200자 초과) 파일 자리를 모른다 — «없다» 가 아니라 «모른다» 다.
    const file = cwd ? forkCopyDest({ harness: "claude", convId: f.convId, cwd, claudeRoot: f.claudeRoot, codexHome: "" }) : null;
    present = file ? await isNonEmptyFile(file) : null;
    running = await (f.running ?? runningClaude)(f.claudeRoot, f.convId).catch(() => null);
  } else if (f.harness === "codex") {
    const file = f.codexHome ? await findCodexRollout(f.codexHome, f.convId) : null;
    present = file ? await isNonEmptyFile(file) : false;
    if (file && !cwd) cwd = (await codexRolloutCwd(file)) ?? "";
    if (file) running = await held(file);
  } else if (f.harness === "cursor") {
    const chat = f.cursorHome ? await findCursorChat(f.cursorHome, f.convId) : null;
    present = chat ? chat.has : false;
    if (chat?.cwd && !cwd) cwd = path.resolve(chat.cwd);
    if (chat) running = await held(path.join(chat.dir, "store.db"));
    //  실행 파일 판정은 이을 대화가 있을 때만 한다(없으면 어차피 안 연다 — `cursor-agent --version` 한 번이 수 초 걸릴 수 있다).
    if (present) {
      const r = await (f.cursorReady ?? (() => cursorBinReady()))().catch(() => ({ ready: null, note: null }));
      harnessReady = r.ready; harnessNote = r.note;
    }
  }
  //  #6123 — 쥔 프로세스가 라이블리 세션 안에서 돌면 그 세션 id 를 함께 돌려준다(상민님 2026-12-12 신고: 이어받기가 «이 대화는 지금 열려
  //   있어요(프로세스 71183)» 로만 막혔는데, 그 «창» 은 사이드바에 다른 이름으로 서 있던 그 사람의 웹 터미널 세션이었다).
  if (running) {
    const box = await (f.boxOf ?? boxOfPid)(running.pid).catch(() => null);
    if (box) running = { ...running, box };
  }
  const dirExists = cwd ? await fsp.stat(cwd).then((s) => s.isDirectory()).catch(() => false) : false;
  const coord = cwd ? await f.coordOf(cwd).catch(() => null) : null;
  return { ok: true, present, running, runningUnknown, coord, dirExists, cwd: cwd || null, harnessReady, harnessNote };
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
  const { claudeRoot, codexHome } = forkHomes(user, null, typeof a.hostProfile === "boolean" ? a.hostProfile : undefined);
  //  Cursor 는 설정 폴더를 env 로 못 바꾼다(~/.cursor 고정 — lively-onboarding 도구별 자리 표).
  const cursorHome = path.join(process.env.HOME || os.homedir(), ".cursor");
  return probeConversationAt({
    harness: String(a.harness || ""), convId: String(a.convId || ""), cwd: String(a.cwd || ""),
    claudeRoot, codexHome, cursorHome, coordOf: (abs) => sessionCoordOf(user, abs),
  });
}
