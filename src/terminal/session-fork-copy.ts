// 복제 기록 복사(#5925) — 원래 세션의 대화 파일을 **복제를 누른 사람의 하네스 자리**로 옮겨 둔다.
//
//  왜: 하네스의 복제 수단(claude `--resume <id> --fork-session` · codex `fork <id>`)은 **띄운 사람의 설정 폴더**에서 대화를 찾는다.
//   다른 사람이 만든 세션의 대화 파일은 그 사람 자리에 있어서, 누른 사람 이름으로 띄우면 «대화를 찾을 수 없음» 으로 끝난다.
//   그래서 종전(#3870)엔 복제본을 주인 이름으로 띄웠다 — 그 결과 주인이 복제본을 다 보고, 누른 사람은 주인이 아니었다(원준 신고).
//   지금은 파일을 누른 사람 자리로 복사한 뒤 그 사람 이름으로 띄운다. 자리 셈은 session-fork.forkCopyDest(순수)가 한다.
//
//  읽기: 중앙 세션은 대화창과 같은 관문(transcript-fs — 로컬 fs 또는 멤버 실행환경 중계), 노드 세션은 노드 op chatTranscript 청크.
//  쓰기: 누른 사람의 OS 계정이 있으면(격리 · 매니지드) 멤버 경계(memberWriteFrom), 없으면 로컬 fs. 둘 다 **임시 파일에 쓴 뒤 옮긴다** —
//   중간에 끊겨도 반쪽 파일이 하네스가 찾는 이름으로 남지 않는다.
//  다른 컴퓨터(노드)에서 띄울 때(#5925 후속): 게이트웨이가 기록을 덩어리로 보내고(forkStage op) 그 PC 가 받아 두었다가, 다 받으면
//   **같은 writeForkCopy** 로 제 하네스 자리에 둔다(runForkStage). 자리 셈도 그 PC 가 한다 — 그 PC 의 홈·작업 폴더는 그 PC 만 안다.
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { LivelyUser } from "../context.js";
import { MEMBER_HOME_BASE, ensureMemberOsUser, profileConfigDir, resolveRootPath } from "./profiles.js";
import { memberMkdir, memberMv, memberNodeJson, memberRm, memberWriteFrom } from "./terminal-member-fs.js";
import { forkCopyDest } from "./session-fork.js";
import { fileReader } from "./harness-io/window.js";

/** 복사할 원본 — 크기와 구간 읽기. 짧게 돌아온 읽기는 «거기까지» 다(ByteReader 계약). */
export interface ForkSource { size: number; read(start: number, end: number): Promise<Buffer> }

/** 한 번에 읽는 양 — 멤버 중계 · 노드 왕복 수를 줄이되 메모리에 한 번에 많이 들지 않게. */
const COPY_CHUNK = 4 * 1024 * 1024;

/**
 * 원본을 처음부터 끝까지 덩어리로 낸다. 크기보다 짧게 끝나면 **던진다** — 앞부분만 복사된 대화로 복제본을 띄우면
 *  «복제했다» 는 답과 함께 대화 일부를 모르는 세션이 뜬다(그보다 거절이 낫다).
 */
export async function* forkSourceChunks(src: ForkSource, chunk = COPY_CHUNK): AsyncGenerator<Buffer> {
  let at = 0;
  while (at < src.size) {
    const end = Math.min(src.size, at + chunk);
    const buf = await src.read(at, end);
    if (!buf.length) throw new Error(`대화 기록을 끝까지 읽지 못했습니다(${at}/${src.size} 바이트)`);
    const part = buf.length > end - at ? buf.subarray(0, end - at) : buf;
    yield part;
    at += part.length;
  }
}

/**
 * 누른 사람의 하네스가 대화를 찾는 뿌리 — createSession 이 그 사람의 세션을 띄우는 규칙과 **같아야** 한다(sessions.ts 신뢰 심기 자리와 같은 셈).
 *  · 격리(OS 계정 있음 · 매니지드 포함): 그 계정 홈의 `.claude` · `.codex` (CLAUDE_CONFIG_DIR 을 주지 않는다).
 *  · 비격리: claude 는 그 사람 전용 프로필(CLAUDE_CONFIG_DIR, #1014) — 단일 사용자 스위치(LIVELY_MULTIPROFILE=0)면 이 호스트 홈.
 *    codex 는 CODEX_HOME 을 주지 않아 늘 이 호스트 홈이다.
 *  · hostProfile(#1541 — 내 PC 노드에서 내가 여는 세션): CLAUDE_CONFIG_DIR 을 주지 않으므로 그 PC 의 홈 `.claude` 다.
 */
export function forkHomes(user: LivelyUser, osUser: string | null, hostProfile = false): { claudeRoot: string; codexHome: string } {
  if (osUser) {
    const home = path.join(MEMBER_HOME_BASE, osUser);
    return { claudeRoot: path.join(home, ".claude"), codexHome: path.join(home, ".codex") };
  }
  const home = process.env.HOME || os.homedir();
  return {
    claudeRoot: process.env.LIVELY_MULTIPROFILE !== "0" && !hostProfile ? profileConfigDir(user) : path.join(home, ".claude"),
    codexHome: path.join(home, ".codex"),
  };
}

const isInside = (file: string, root: string): boolean => {
  const rel = path.relative(root, file);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/**
 * 게이트웨이가 **제 권한으로** 주인 자리의 대화 파일을 열 때(로컬 fs 갈래) — 링크를 따라 주인 뿌리 밖의 파일을 읽지 않는다.
 *  왜(#5925 격리 리뷰): 주인은 제 `~/.claude/projects/…/<id>.jsonl` 을 링크로 바꿀 수 있다. 대화창은 그 파일을 JSONL 로 파싱해
 *   알아보는 줄만 보이지만, 복제는 **바이트를 통째로** 누른 사람 자리에 옮긴다 — 게이트웨이만 읽을 수 있는 파일(비밀·남의 자격)이
 *   그렇게 새어 나간다. 그래서 ① 마지막 마디가 링크면 열지 않고(O_NOFOLLOW) ② 일반 파일만 ③ 실제 경로가 주인 뿌리(실경로) 안이고
 *   ④ 연 파일과 그 실제 경로가 **같은 파일**(dev·ino)일 때만 읽는다 — 확인과 열기 사이에 바꿔치기해도 연 파일이 기준이다.
 *  멤버 중계 갈래는 읽기가 **주인 uid** 로 돈다(주인 권한 이상을 못 읽는다) — 여기를 거치지 않는다.
 */
export async function openLocalForkSource(file: string, roots: readonly string[]): Promise<{ src: ForkSource; close(): Promise<void> }> {
  const fh = await fsp.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error("대화 기록이 일반 파일이 아닙니다");
    const real = await fsp.realpath(file);
    const realRoots = (await Promise.all(roots.map((r) => fsp.realpath(r).catch(() => null)))).filter((r): r is string => !!r);
    if (!realRoots.some((r) => isInside(real, r))) throw new Error("대화 기록이 그 사람의 자리 밖을 가리킵니다");
    const at = await fsp.stat(real);
    if (at.dev !== st.dev || at.ino !== st.ino) throw new Error("대화 기록이 읽는 사이 바뀌었습니다");
    const r = fileReader(fh);
    return { src: { size: st.size, read: (a, z) => r.read(a, z) }, close: () => fh.close() };
  } catch (e) {
    await fh.close().catch(() => undefined);
    throw e;
  }
}

/** 끝을 읽는 창 — 마지막 줄 끝(줄바꿈)을 찾는 데만 쓴다. */
const TAIL_WINDOW = 1024 * 1024;

/**
 * 원본을 **마지막 온전한 줄까지**로 자른다. 살아 있는 세션의 파일은 하네스가 지금 한 줄을 쓰는 중일 수 있다 — 크기를 재는 순간의
 *  꼬리는 반쪽 JSON 줄이다(#5925 격리 리뷰). 끝 창(1MB)에 줄바꿈이 없으면 자를 곳을 모르므로 그대로 둔다.
 */
export async function wholeLines(src: ForkSource): Promise<ForkSource> {
  if (!src.size) return src;
  const from = Math.max(0, src.size - TAIL_WINDOW);
  const tail = await src.read(from, src.size);
  const nl = tail.lastIndexOf(0x0a);
  if (nl < 0) return src;
  const size = from + nl + 1;
  return size === src.size ? src : { size, read: src.read };
}

/** 옮겨 둔 복제 기록을 치운다 — 복제본을 띄우지 못했을 때(쓰일 데가 없는 대화 사본을 남기지 않는다). 실패는 삼킨다. */
export async function removeForkCopy(dest: { osUser: string | null; file: string }): Promise<void> {
  if (dest.osUser) await memberRm(dest.osUser, dest.file).catch(() => undefined);
  else await fsp.rm(dest.file, { force: true }).catch(() => undefined);
}

/** 멤버 경계에서 만든 파일을 그 사람만 읽게(0600) — `cat > 파일` 은 그 계정의 umask 를 따른다(#5925 격리 리뷰). 고정 스크립트, 경로는 입력으로. */
const CHMOD_600_JS = 'let d="";process.stdin.on("data",(c)=>{d+=c}).on("end",()=>{require("fs").chmodSync(JSON.parse(d).file,0o600);process.stdout.write("null")})';

/** 임시 파일 이름 — 하네스의 파일 규약(`*.jsonl` · `rollout-*.jsonl`)에 안 걸리게 꼬리를 바꾼다. */
const tmpOf = (file: string): string => `${file}.lively-fork-${crypto.randomBytes(4).toString("hex")}.tmp`;

/** 원본을 dest.file 로 복사한다(임시 파일 → 옮기기). 실패하면 임시 파일을 치우고 던진다. 크기로 거절하지 않는다(session-fork 의 ⚠). */
export async function writeForkCopy(src: ForkSource, dest: { osUser: string | null; file: string }): Promise<void> {
  const dir = path.dirname(dest.file);
  const tmp = tmpOf(dest.file);
  if (dest.osUser) {
    const osUser = dest.osUser;
    await memberMkdir(osUser, dir);
    try {
      await memberWriteFrom(osUser, tmp, Readable.from(forkSourceChunks(src)), src.size);
      await memberNodeJson(osUser, CHMOD_600_JS, { file: tmp });
      await memberMv(osUser, tmp, dest.file);
    } catch (e) {
      await memberRm(osUser, tmp).catch(() => undefined);
      throw e;
    }
    return;
  }
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await pipeline(Readable.from(forkSourceChunks(src)), fs.createWriteStream(tmp, { mode: 0o600 }));
    await fsp.rename(tmp, dest.file);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

// ── 다른 컴퓨터에서 받기(forkStage op, #5925 후속) ─────────────────────────────────────────

/** 노드로 보내는 덩어리 — base64 로 약 683KB, 게이트웨이↔노드 웹소켓 maxPayload(1MB) 아래(terminal-files NODE_FS_CHUNK 와 같은 이유). */
export const FORK_STAGE_CHUNK = 512 * 1024;
/** 받는 중인 기록의 표식 — 게이트웨이가 한 복제마다 새로 만든다. 이 꼴만 받는다(파일 이름이 된다). */
export const FORK_STAGE_RE = /^[a-f0-9]{24}$/;
/** 끝나지 못한 받기(창을 닫음 · 게이트웨이 재시작)는 이만큼 지나면 다음 받기가 치운다. */
const STAGE_TTL_MS = 2 * 60 * 60 * 1000;

/** 받는 중인 기록을 두는 곳 — 이 프로그램 계정의 홈 아래(여럿이 쓰는 /tmp 가 아니다: 남이 먼저 만든 폴더·링크에 쓰지 않게). */
export function forkStageDir(home: string = process.env.HOME || os.homedir()): string {
  return path.join(home, ".lively", "fork-stage");
}

async function stageDirReady(dir: string): Promise<void> {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await fsp.lstat(dir);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (!st.isDirectory() || (uid !== null && st.uid !== uid)) throw new Error("복제 기록 받기: 받아 둘 폴더가 이 프로그램의 것이 아닙니다");
}

async function sweepStages(dir: string, now = Date.now()): Promise<void> {
  let names: string[] = [];
  try { names = await fsp.readdir(dir); } catch { return; }
  for (const n of names) {
    if (!n.endsWith(".part")) continue;
    const f = path.join(dir, n);
    const st = await fsp.lstat(f).catch(() => null);
    if (st && now - st.mtimeMs > STAGE_TTL_MS) await fsp.rm(f, { force: true }).catch(() => undefined);
  }
}

/**
 * 받은 기록을 둘 자리 — 이 컴퓨터에서 그 사람 이름으로 띄울 세션이 찾을 바로 그 자리(createSession 과 같은 셈: OS 계정 · 작업 폴더 · 설정 폴더).
 *  게이트웨이가 경로를 보내지 않는다 — 좌표(루트·하위 경로)와 대화 id 만 받고 자리는 여기서 정한다.
 */
async function stageDest(user: LivelyUser, a: Record<string, unknown>): Promise<{ osUser: string | null; file: string } | null> {
  const osUser = await ensureMemberOsUser(user);
  const cwd = await resolveRootPath(user, String(a.rootKey || "personal"), String(a.subpath || ""), osUser).then((r) => r.abs);
  const file = forkCopyDest({
    harness: String(a.harness || ""), convId: String(a.convId || ""), cwd, ...forkHomes(user, osUser, a.hostProfile === true),
    sourceName: a.sourceName ? String(a.sourceName) : null, firstLine: a.firstLine ? String(a.firstLine) : null,
  });
  return file ? { osUser, file } : null;
}

/**
 * forkStage op — 게이트웨이가 보낸 복제 기록을 받아 이 컴퓨터의 그 사람 하네스 자리에 둔다.
 *  · { offset, data } 덩어리를 차례로(0 이면 새로 · 아니면 지금까지 받은 크기와 같아야 이어 붙인다 — 순서가 어긋나면 던진다)
 *  · { commit, total } 다 받았으면 크기를 맞춰 보고 writeForkCopy(임시 파일 → 옮기기)로 둔다. 받아 둔 조각은 지운다.
 *  · { abort } 받던 조각을 지운다. committed 면 둔 기록도 지운다(복제본을 못 띄웠을 때).
 */
export async function runForkStage(user: LivelyUser, a: Record<string, unknown>, home?: string): Promise<{ ok: true; size?: number; file?: string }> {
  const stage = String(a.stage ?? "");
  if (!FORK_STAGE_RE.test(stage)) throw new Error("복제 기록 받기: 표식이 잘못되었습니다");
  const dir = forkStageDir(home);
  const part = path.join(dir, `${stage}.part`);
  if (a.abort === true) {
    await fsp.rm(part, { force: true }).catch(() => undefined);
    if (a.committed === true) { const d = await stageDest(user, a).catch(() => null); if (d) await removeForkCopy(d); }
    return { ok: true };
  }
  await stageDirReady(dir);
  if (a.commit === true) {
    const fh = await fsp.open(part, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const st = await fh.stat();
      const total = Number(a.total);
      if (!st.isFile() || st.size !== total) throw new Error(`복제 기록 받기: 받은 크기가 맞지 않습니다(${st.size}/${a.total})`);
      const d = await stageDest(user, a);
      if (!d) throw new Error("복제 기록을 둘 자리를 정하지 못했습니다 — 작업 폴더 경로가 너무 깁니다");
      const r = fileReader(fh);
      await writeForkCopy({ size: st.size, read: (x, y) => r.read(x, y) }, d);
      return { ok: true, file: d.file };
    } finally {
      await fh.close().catch(() => undefined);
      await fsp.rm(part, { force: true }).catch(() => undefined);
    }
  }
  const offset = Number(a.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("복제 기록 받기: 위치가 잘못되었습니다");
  const buf = Buffer.from(String(a.data ?? ""), "base64");
  if (offset === 0) {
    await sweepStages(dir);
    await fsp.writeFile(part, buf, { mode: 0o600, flag: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0) });
  } else {
    const st = await fsp.lstat(part).catch(() => null);
    if (!st || !st.isFile() || st.size !== offset) throw new Error("복제 기록 받기: 덩어리 순서가 어긋났습니다 — 다시 복제해 주세요");
    await fsp.appendFile(part, buf);
  }
  return { ok: true, size: offset + buf.length };
}
