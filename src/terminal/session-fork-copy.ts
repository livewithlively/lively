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
import { logger } from "../log.js";
import { sameVolume } from "../agent-runtime/file-digest.js";
import { memberHomes } from "../node/member-ai.js";
import { onNode } from "../exec-topology.js";
import { ownerId, MEMBER_HOME_BASE, ensureMemberOsUser, profileConfigDir, resolveRootPath } from "./profiles.js";
import { memberMkdir, memberMv, memberNodeJson, memberRm, memberShOut, memberWriteFrom } from "./terminal-member-fs.js";
import { forkCopyDest } from "./session-fork.js";
import { fileReader } from "./harness-io/window.js";
import { codexRolloutConvId, parseCodex } from "./harness-io/codex.js";
import { RESUME_ID_RE } from "./catalog.js";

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
export function forkHomes(user: LivelyUser, osUser: string | null, hostProfile?: boolean): { claudeRoot: string; codexHome: string } {
  if (osUser) {
    const home = path.join(MEMBER_HOME_BASE, osUser);
    return { claudeRoot: path.join(home, ".claude"), codexHome: path.join(home, ".codex") };
  }
  if (onNode() && hostProfile === false) return memberHomes(ownerId(user));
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
    const st = await fh.stat({ bigint: true });   // 파일 번호가 2^53 을 넘으면 number 는 낮은 자리를 잃는다
    if (!st.isFile()) throw new Error("대화 기록이 일반 파일이 아닙니다");
    const real = await fsp.realpath(file);
    const realRoots = (await Promise.all(roots.map((r) => fsp.realpath(r).catch(() => null)))).filter((r): r is string => !!r);
    if (!realRoots.some((r) => isInside(real, r))) throw new Error("대화 기록이 그 사람의 자리 밖을 가리킵니다");
    const at = await fsp.stat(real, { bigint: true });
    if (!sameVolume(at, st) || at.ino !== st.ino) throw new Error("대화 기록이 읽는 사이 바뀌었습니다");
    const r = fileReader(fh);
    return { src: { size: Number(st.size), read: (a, z) => r.read(a, z) }, close: () => fh.close() };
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

// 이미 열린 대화는 보존한다. 존재 확인과 파일 게시 사이에 생긴 기록도 덮지 않는다.
const LINK_NEW_ROLLOUT_JS = String.raw`let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const { from, to } = JSON.parse(input);
  try {
    require("fs").linkSync(from, to);
    process.stdout.write("true");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    process.stdout.write("false");
  }
});`;

/** 임시 파일 이름 — 하네스의 파일 규약(`*.jsonl` · `rollout-*.jsonl`)에 안 걸리게 꼬리를 바꾼다. */
const tmpOf = (file: string): string => `${file}.lively-fork-${crypto.randomBytes(4).toString("hex")}.tmp`;

/** 원본을 dest.file 로 복사한다(임시 파일 → 옮기기). 실패하면 임시 파일을 치우고 던진다. 크기로 거절하지 않는다(session-fork 의 ⚠). */
export async function writeForkCopy(src: ForkSource, dest: { osUser: string | null; file: string }, { preserveExisting = false } = {}): Promise<boolean> {
  const dir = path.dirname(dest.file);
  const tmp = tmpOf(dest.file);
  if (dest.osUser) {
    const osUser = dest.osUser;
    await memberMkdir(osUser, dir);
    try {
      await memberWriteFrom(osUser, tmp, Readable.from(forkSourceChunks(src)), src.size);
      await memberNodeJson(osUser, CHMOD_600_JS, { file: tmp });
      if (preserveExisting) {
        try { return await memberNodeJson<boolean>(osUser, LINK_NEW_ROLLOUT_JS, { from: tmp, to: dest.file }); }
        finally { await memberRm(osUser, tmp).catch(() => undefined); }
      }
      await memberMv(osUser, tmp, dest.file);
    } catch (e) {
      await memberRm(osUser, tmp).catch(() => undefined);
      throw e;
    }
    return true;
  }
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await pipeline(Readable.from(forkSourceChunks(src)), fs.createWriteStream(tmp, { mode: 0o600 }));
    if (preserveExisting) {
      try {
        await fsp.link(tmp, dest.file);
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
        return false;
      } finally { await fsp.rm(tmp, { force: true }).catch(() => undefined); }
    }
    await fsp.rename(tmp, dest.file);
    return true;
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

/** 멤버 경계에서 그 자리를 잰다 — 없으면(ENOENT) {missing}, 그 밖의 실패는 던진다(종료코드 1). 고정 스크립트, 경로는 입력으로. */
const STAT_JS = 'let d="";process.stdin.on("data",(c)=>{d+=c}).on("end",()=>{let o;try{const s=require("fs").lstatSync(JSON.parse(d).file);o={size:s.size,file:s.isFile()}}catch(e){if(e&&e.code==="ENOENT")o={missing:true};else{process.stderr.write(String(e&&e.message||e));process.exit(1)}}process.stdout.write(JSON.stringify(o))})';

/**
 * 그 자리에 이미 있는 기록의 크기 — **없을 때만** null. 못 재면(권한 · 중계 실패) 던진다(격리 리뷰 2차 B):
 *  «모른다» 를 «없다» 로 읽으면 있던 (남의) 파일을 덮고, 못 띄웠을 때 «새로 만든 것» 이라며 지운다.
 *  파일이 아닌 것(폴더 등)이 그 자리에 있어도 던진다 — 크기로 «이미 있다» 고 넘기면 하네스가 못 읽는 자리에서 복제가 뜬다.
 */
type DestStat = { missing?: boolean; size?: number; file?: boolean };
const statDest = (dest: { osUser: string | null; file: string }): Promise<DestStat> =>
  dest.osUser
    ? memberNodeJson<DestStat>(dest.osUser, STAT_JS, { file: dest.file })
    : fsp.lstat(dest.file).then((s) => ({ size: s.size, file: s.isFile() }), (e: NodeJS.ErrnoException) => {
      if (e?.code === "ENOENT") return { missing: true };
      throw e;
    });
async function destSize(dest: { osUser: string | null; file: string }, stat: typeof statDest = statDest): Promise<number | null> {
  const r = await stat(dest);
  if (r?.missing) return null;
  if (typeof r?.size !== "number" || !r.file) throw new Error("복제 기록을 둘 자리에 대화 기록이 아닌 것이 있습니다");
  return r.size;
}

/**
 * 복제 기록을 그 자리에 둔다 — 같은 대화의 기록이 **이미 그 자리에 있고 원본만큼 길면 건드리지 않는다**.
 *  왜(#5925 격리 리뷰 2차): 홈을 함께 쓰는 자리(비격리 codex · 내 PC 의 hostProfile · 단일 사용자 스위치)에서는 그 자리가 **원래 세션이
 *   지금 쓰는 파일**일 수 있다. 덮으면 조금 전에 읽은(더 짧은) 사본으로 살아 있는 대화를 자르고, 못 띄웠을 때 치우면 원래 대화를 지운다.
 *   대화 id 는 대화마다 하나라 그 자리의 파일은 같은 대화이고, 하네스는 덧붙이기만 하므로 더 길거나 같으면 그쪽이 최신이다.
 *  created = 이번에 **새로 만들었나** — 치우기(못 띄웠을 때)는 이때만 한다. 전부터 있던 것은 남의 것일 수 있다.
 */
export async function placeForkCopy(src: ForkSource, dest: { osUser: string | null; file: string }, o: { stat?: typeof statDest } = {}): Promise<{ created: boolean; wrote: boolean }> {
  const have = await destSize(dest, o.stat);
  if (have !== null && have >= src.size) return { created: false, wrote: false };
  await writeForkCopy(src, dest);
  return { created: have === null, wrote: true };
}

// ── 중앙에서 연 codex 대화 이어 열기(#6302) ─────────────────────────────────────────────
//  기록만 남은 codex 대화의 [이어서 대화하기](sessions/archived-resume.ts — 중앙 · 공유 루트 아래)는 그 사람의 codex 자리에 그 대화가
//   있어야 `codex resume <id>` 가 잇는다. 하네스는 대화 id 로 `<홈>/.codex/sessions/Y/M/D/rollout-<시각>-<id>.jsonl` 을 찾는다
//   (날짜 칸은 상관없다 — session-fork forkCopyDest 머리말의 0.172 실측). 그래서 ① 그 id 의 rollout 이 **이미 있으면 안 건드리고**
//   (지금 쓰는 파일일 수 있고, 같은 id 의 rollout 이 둘이면 codex 가 어느 쪽을 이을지 모른다) ② 없을 때만 중앙 기록을 둔다.
//  ⚠ «못 쟀다» 를 «없다» 로 접지 않는다 — 못 보는 자리에 사본을 하나 더 만들면 ① 의 두 벌이 된다. 그래서 찾기 실패는 던진다.

/**
 * 그 홈의 codex 대화 파일을 대화 id 로 찾는 node 한 줄(멤버 경계 — 격리 홈은 게이트웨이가 못 읽어 그 사람 uid 로 돈다).
 *  고정 리터럴 · 값은 stdin JSON `{root, convId}`. 날짜 칸(YYYY/MM/DD)만 돌고 이름의 대화 id 칸이 **통째로** 같아야 한다
 *  (codexRolloutConvId 와 같은 규약 — 시험이 두 갈래의 답을 견준다). 뿌리가 없으면 null · 그 밖의 실패는 종료코드 1(= 못 쟀다).
 */
export const FIND_ROLLOUT_JS = String.raw`let d="";process.stdin.on("data",(c)=>{d+=c}).on("end",()=>{const fs=require("fs"),p=require("path");let hit=null;try{const {root,convId}=JSON.parse(d);const RE=/^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([A-Za-z0-9][A-Za-z0-9._-]*)\.jsonl$/;const ls=(x)=>{try{return fs.readdirSync(x,{withFileTypes:true})}catch(e){if(e&&e.code==="ENOENT")return [];throw e}};const dirs=(x,re)=>ls(x).filter((e)=>e.isDirectory()&&re.test(e.name)).map((e)=>p.join(x,e.name));out:for(const y of dirs(root,/^\d{4}$/))for(const m of dirs(y,/^\d{2}$/))for(const dd of dirs(m,/^\d{2}$/))for(const f of ls(dd)){const r=RE.exec(f.name);if(f.isFile()&&r&&r[1]===convId){hit=p.join(dd,f.name);break out}}}catch(e){process.stderr.write(String(e&&e.message||e));process.exit(1)}process.stdout.write(JSON.stringify(hit))});`;

/** 로컬 fs 갈래 — FIND_ROLLOUT_JS 와 같은 규칙. 없는 칸은 건너뛰고(ENOENT) 그 밖의 실패(권한 등)는 던진다. */
async function findCodexRolloutLocal(root: string, convId: string): Promise<string | null> {
  const ls = async (d: string): Promise<fs.Dirent[]> => {
    try { return await fsp.readdir(d, { withFileTypes: true }); }
    catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return []; throw e; }
  };
  const dirs = async (d: string, re: RegExp): Promise<string[]> => (await ls(d)).filter((e) => e.isDirectory() && re.test(e.name)).map((e) => path.join(d, e.name));
  for (const y of await dirs(root, /^\d{4}$/)) {
    for (const m of await dirs(y, /^\d{2}$/)) {
      for (const day of await dirs(m, /^\d{2}$/)) {
        for (const f of await ls(day)) if (f.isFile() && codexRolloutConvId(f.name) === convId) return path.join(day, f.name);
      }
    }
  }
  return null;
}

/** 그 사람 codex 자리(`<codexHome>/sessions`)에서 그 대화의 rollout — 없으면 null. 못 재면 던진다. osUser 가 있으면 그 사람 uid 로 찾는다. */
export async function findCodexRolloutAt(where: { osUser: string | null; codexHome: string }, convId: string): Promise<string | null> {
  if (!convId || !where.codexHome) return null;
  const root = path.join(where.codexHome, "sessions");
  if (where.osUser) {
    const r = await memberNodeJson<unknown>(where.osUser, FIND_ROLLOUT_JS, { root, convId });
    return typeof r === "string" && r ? r : null;
  }
  return findCodexRolloutLocal(root, convId);
}

/**
 * 그 사람 codex 자리에 그 대화가 있게 한다 — 있으면 그대로(found), 없으면 중앙 기록(src)을 codex 가 찾는 이름으로 둔다(created).
 *  첫 줄의 시각으로 위치를 정하고 임시 파일을 작성한다. 대상의 기존 내용을 보존하기 위해 링크로 게시한다.
 */
export async function ensureCodexRollout(
  src: ForkSource, where: { osUser: string | null; codexHome: string }, convId: string, firstLine: string | null,
): Promise<{ file: string; created: boolean; found: boolean }> {
  const have = await findCodexRolloutAt(where, convId);
  if (have) return { file: have, created: false, found: true };
  const file = forkCopyDest({ harness: "codex", convId, cwd: "", claudeRoot: "", codexHome: where.codexHome, firstLine });
  if (!file) throw new Error("codex 대화 기록을 둘 자리를 정하지 못했습니다(대화 id 형식)");
  const dest = { osUser: where.osUser, file };
  const previous = await destSize(dest);
  if (previous !== null) return { file, created: false, found: true };
  const created = await writeForkCopy(src, dest, { preserveExisting: true });
  if (!created && await destSize(dest) === null) throw new Error("대화 기록이 이어 여는 동안 사라졌습니다");
  return { file, created, found: !created };
}

// ── 구성원별 CODEX_HOME 으로 옮기기 전의 대화 이어받기 (#6053) ───────────────────────────────
//  여럿이 쓰는 컴퓨터는 세션을 구성원별 CODEX_HOME 으로 띄운다(#6355 — node/member-ai.ts). 그 전에 만든 대화의 기록은 그 컴퓨터의
//   기본 codex 홈(`~/.codex/sessions/…`)에 남아 있어서, 복원이 `codex resume <id>` 를 구성원 홈에서 띄우면 «No saved session found» 로
//   끝났다(2026-12-21 원준님 실측 — 12/10 에 만든 세션을 다시 열자 셸만 남았다). 그래서 복원이 띄우기 전에 그 기록을 구성원 홈에 **복사**한다.
//  · 옮기지 않는다 — 기본 홈의 원본은 그대로 둔다(그 컴퓨터에서 직접 codex 를 켜는 사람이 계속 읽는다 · 되돌릴 수 있다).
//  · 구성원 홈에 그 대화가 이미 있으면 건드리지 않는다(ensureCodexRollout 과 같은 규율 — 같은 id 의 rollout 이 둘이면 안 된다).
//  · 날짜 칸은 원본 그대로 둔다(codex 는 대화 id 로 찾는다 — 위 #6302 머리말).
//  · 부르는 자리는 복원뿐이다(CreateInput.resumeRollout 머리말 — 그 대화가 그 사람 세션의 것임을 게이트웨이가 확인한 자리).

/**
 * 구성원 codex 홈에 그 대화가 없으면 이 컴퓨터 기본 codex 홈의 기록을 복사해 둔다. 돌려주는 값:
 *  `present` 구성원 홈에 이미 있다 · `adopted` 방금 복사했다 · `none` 기본 홈에도 없다(가져올 것이 없다).
 *  reported = 훅이 보고한 경로(있으면 그 파일만 본다 — 이 대화의 이름이고 기본 홈 안일 때). 없거나 맞지 않으면 기본 홈에서 대화 id 로 찾는다.
 *  읽기 · 쓰기 실패는 던진다 — 부르는 쪽이 삼키고 종전대로 띄운다(못 가져와도 세션은 뜬다).
 */
export async function adoptHostCodexRollout(o: { hostCodexHome: string; codexHome: string; convId: string; reported?: string | null }): Promise<"present" | "adopted" | "none"> {
  if (!o.convId || !o.codexHome || !o.hostCodexHome || path.resolve(o.codexHome) === path.resolve(o.hostCodexHome)) return "none";
  if (await findCodexRolloutAt({ osUser: null, codexHome: o.codexHome }, o.convId)) return "present";
  const hostRoot = path.join(o.hostCodexHome, "sessions");
  const inHost = (p: string): string | null => {
    const rel = path.relative(hostRoot, path.resolve(p));
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : null;
  };
  const reported = String(o.reported || "");
  let file = reported && codexRolloutConvId(path.basename(reported)) === o.convId && inHost(reported) ? reported : null;
  if (file && !(await fsp.lstat(file).then((s) => s.isFile(), () => false))) file = null;
  file ??= await findCodexRolloutLocal(hostRoot, o.convId);
  const rel = file ? inHost(file) : null;
  if (!file || !rel) return "none";
  const opened = await openLocalForkSource(file, [hostRoot]);   // 일반 파일 · 기본 홈 안(링크로 밖을 가리키면 거절)
  try {
    const src = await wholeLines(opened.src);
    if (!src.size) return "none";                               // 빈 기록은 이어 열 대화가 없다
    const created = await writeForkCopy(src, { osUser: null, file: path.join(o.codexHome, "sessions", rel) }, { preserveExisting: true });
    return created ? "adopted" : "present";                     // 그 사이 그 자리에 생겼으면 그쪽을 둔다
  } finally { await opened.close().catch(() => undefined); }
}

// ── 이어 열 codex 대화가 마지막에 쓴 모델 (#6830) ─────────────────────────────────────────
//  `codex resume <id>` · `codex fork <id>` 는 모델을 주지 않으면 그 대화가 마지막에 쓴 모델로 뜬다. OpenAI 가 그 모델을 없앴으면 열린 대화가
//   매 턴 «The 'gpt-5.6-sol' model is not supported …» 로 끝난다(실측 2026-12-29 · 0.180.0). 세션의 flags 로는 알 수 없다: 한 번 다시 연
//   세션에는 모델이 적혀 있지 않고(resume-plan restoreModelPlan), 터미널에서 바꾼 것도 적히지 않는다. 그래서 대화 기록에서 읽는다.

export interface LastUse { model: string; effort: string }
const NO_USE: LastUse = { model: "", effort: "" };
/** 기록의 끝에서 이만큼만 본다. 모델은 턴의 머리마다 적히므로(turn_context) 마지막 턴 하나가 들어오면 된다. */
export const LAST_USE_TAIL = 8 * 1024 * 1024;
/** 모델이 적힌 줄. 도구 출력에 글로 적힌 같은 말은 따옴표가 `\"` 로 바뀌어 있어 맞지 않는다. */
const USE_LINE = '"type":"(turn_context|thread_settings_applied)"';

/** 한 자리에서 읽는다 — 그 대화의 기록이 없으면 null 이다. */
async function lastUseIn(where: { osUser: string | null; codexHome: string }, convId: string): Promise<LastUse | null> {
  let text = "";   // 첫 줄(어느 회사의 서버로 연 대화인지 적혀 있다) + 끝부분
  if (where.osUser) {   // 격리 홈은 그 사람 uid 로 읽는다. 왕복이 0.5~1초라 찾기와 읽기를 한 번에 한다
    const root = `'${path.join(where.codexHome, "sessions").replace(/'/g, "'\\''")}'`;
    text = await memberShOut(where.osUser, `f=$(ls -t ${root}/*/*/*/rollout-????-??-??T??-??-??-${convId}.jsonl 2>/dev/null | head -n 1); [ -z "$f" ] || { head -n 1 "$f"; tail -c ${LAST_USE_TAIL} "$f" | grep -aE '${USE_LINE}' | tail -n 3; }`);
  } else {
    const file = await findCodexRolloutAt(where, convId); if (!file) return null;
    const fh = await fsp.open(file, "r");
    try {
      const { size } = await fh.stat(), part = async (from: number, to: number): Promise<string> => (await fileReader(fh).read(from, to)).toString("utf8");
      text = `${(await part(0, Math.min(size, 256 * 1024))).split("\n", 1)[0]}\n${await part(Math.max(0, size - LAST_USE_TAIL), size)}`;
    } finally { await fh.close(); }
  }
  const [head, ...rest] = text.split("\n"), line = new RegExp(USE_LINE), last = rest.filter((l) => line.test(l)).slice(-3).join("\n");
  //  Codex 를 다른 회사의 서버(Azure 등)에 이어 쓰는 사람의 모델 이름은 그 서버가 정한 것이다. 없어졌는지 우리가 모르므로 읽지 않은 것으로 둔다.
  if ([...`${head}\n${last}`.matchAll(/"model_provider(?:_id)?":"([^"]*)"/g)].some((m) => m[1] !== "openai")) return NO_USE;
  const { state } = parseCodex(last, {});
  return { model: String(state.model ?? ""), effort: String(state.effort ?? "") };
}

/**
 * 그 대화가 마지막에 쓴 모델과 강도 — 못 찾거나 못 읽거나 늦으면 빈 글이다. 이어 여는 일을 이 확인이 막지 않는다.
 *  여럿이 쓰는 컴퓨터는 그 사람 자리를 먼저 보고, 거기 기록이 없을 때만 그 컴퓨터의 기본 자리를 본다. 옛 대화는 뜨기 직전에야 그 사람 자리로
 *  옮겨지고(adoptHostCodexRollout), 옮긴 뒤에도 기본 자리에 옛 사본이 남는다.
 */
export async function codexLastUse(user: LivelyUser, osUser: string | null, hostProfile: boolean | undefined, convId: string, waitMs = 3_000): Promise<LastUse> {
  if (!RESUME_ID_RE.test(convId)) return NO_USE;   // 위 셸 한 줄에 그대로 들어간다
  const own = forkHomes(user, osUser, hostProfile).codexHome, host = path.join(process.env.HOME || os.homedir(), ".codex");
  const read = async (): Promise<LastUse> => await lastUseIn({ osUser, codexHome: own }, convId)
    ?? (osUser || own === host ? null : await lastUseIn({ osUser, codexHome: host }, convId)) ?? NO_USE;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`${waitMs}ms 안에 읽지 못했습니다`)), waitMs); });
  try { return await Promise.race([read(), late]); }
  catch (e) { logger.warn({ convId, err: (e as Error).message }, "codex 이어 열기: 마지막에 쓴 모델을 읽지 못했다 — 그대로 연다(#6830)"); return NO_USE; }
  finally { clearTimeout(timer); }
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
  //  전에 다른 권한으로 만들어진 폴더여도 이 프로그램만 들어가게(격리 리뷰 2차).
  if ((st.mode & 0o077) !== 0) await fsp.chmod(dir, 0o700);
}

/**
 * 받다 만 조각을 치운다 — 게이트웨이가 보내다 실패하면 abort 를 보내지만 그 PC 에 닿지 못할 수도 있다(그 abort 는 실패를 삼킨다).
 *  그런 조각은 다음 받기가 시작될 때 여기서 치운다(안전망).
 */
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
    harness: String(a.harness || ""), convId: String(a.convId || ""), cwd, ...forkHomes(user, osUser, typeof a.hostProfile === "boolean" ? a.hostProfile : undefined),
    sourceName: a.sourceName ? String(a.sourceName) : null, firstLine: a.firstLine ? String(a.firstLine) : null,
  });
  return file ? { osUser, file } : null;
}

/**
 * 다 받은 기록을 두는 일 — **비동기로 돈다**(격리 리뷰 2차). 큰 기록을 멤버 경계로 쓰면 노드 RPC 시간(15초)을 넘길 수 있는데, 그때
 *  게이트웨이는 «실패» 를 사람에게 말하고 이 PC 는 계속 써서 큰 사본이 남았다. 이제 commit 은 시작만 하고, 게이트웨이가 status 로
 *  끝을 기다린다(waitForkPlaced). abort 가 오면 끝난 뒤에라도 **이번에 새로 만든 것만** 치운다.
 */
interface PlaceJob { state: "running" | "done" | "error"; file: string; osUser: string | null; created: boolean; error?: string; aborted: boolean; at: number }
const placeJobs = new Map<string, PlaceJob>();
const jobReply = (j: PlaceJob): ForkStageReply => ({ ok: true, state: j.state, file: j.file, created: j.created, ...(j.error ? { error: j.error } : {}) });
function sweepJobs(now = Date.now()): void {
  for (const [k, j] of placeJobs) if (j.state !== "running" && now - j.at > STAGE_TTL_MS) placeJobs.delete(k);
}

export interface ForkStageReply { ok: true; size?: number; state?: "running" | "done" | "error" | "unknown"; file?: string; created?: boolean; error?: string }

/**
 * forkStage op — 게이트웨이가 보낸 복제 기록을 받아 이 컴퓨터의 그 사람 하네스 자리에 둔다.
 *  · { offset, data } 덩어리를 차례로(0 이면 새로 · 아니면 지금까지 받은 크기와 같아야 이어 붙인다 — 순서가 어긋나면 던진다)
 *  · { commit, total } 다 받았으면 크기를 맞춰 보고 **두기를 시작한다**(placeForkCopy — 이미 같은 대화가 더 길게 있으면 안 건드린다)
 *  · { status } 두기가 어떻게 됐나(running · done · error · unknown = 이 PC 가 그 사이 다시 켜졌다)
 *  · { abort } 받던 조각을 지우고, 이번에 새로 만든 기록이 있으면(끝난 뒤에 와도) 그것도 지운다
 */
export async function runForkStage(user: LivelyUser, a: Record<string, unknown>, home?: string): Promise<ForkStageReply> {
  const stage = String(a.stage ?? "");
  if (!FORK_STAGE_RE.test(stage)) throw new Error("복제 기록 받기: 표식이 잘못되었습니다");
  const dir = forkStageDir(home);
  const part = path.join(dir, `${stage}.part`);
  if (a.abort === true) {
    const j = placeJobs.get(stage);
    if (j) {
      j.aborted = true;
      if (j.state === "done" && j.created) { await removeForkCopy({ osUser: j.osUser, file: j.file }); j.created = false; }
    }
    await fsp.rm(part, { force: true }).catch(() => undefined);
    return { ok: true };
  }
  if (a.status === true) {
    const j = placeJobs.get(stage);
    return j ? jobReply(j) : { ok: true, state: "unknown" };
  }
  await stageDirReady(dir);
  if (a.commit === true) {
    const prev = placeJobs.get(stage);
    if (prev) return jobReply(prev);
    sweepJobs();
    const fh = await fsp.open(part, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    let size = 0;
    let d: { osUser: string | null; file: string } | null = null;
    try {
      const st = await fh.stat();
      const total = Number(a.total);
      if (!st.isFile() || st.size !== total) throw new Error(`복제 기록 받기: 받은 크기가 맞지 않습니다(${st.size}/${a.total})`);
      d = await stageDest(user, a);
      if (!d) throw new Error("복제 기록을 둘 자리를 정하지 못했습니다 — 작업 폴더 경로가 너무 깁니다");
      size = st.size;
    } catch (e) {
      await fh.close().catch(() => undefined);
      await fsp.rm(part, { force: true }).catch(() => undefined);
      throw e;
    }
    const dest = d;
    const job: PlaceJob = { state: "running", file: dest.file, osUser: dest.osUser, created: false, aborted: false, at: Date.now() };
    placeJobs.set(stage, job);
    const r = fileReader(fh);
    //  ⚠ 순서: 받던 조각을 치운 **뒤에** 끝났다고 적는다 — 끝났다는 답을 받은 게이트웨이가 보는 자리에 찌꺼기가 없게.
    //   «포기했나(aborted)» 를 보고 끝났다고 적는 사이에는 await 가 없다 — 그 틈에 온 abort 를 놓치지 않는다(놓치면 사본이 남는다).
    const cleanup = async (): Promise<void> => {
      await fh.close().catch(() => undefined);
      await fsp.rm(part, { force: true }).catch(() => undefined);
    };
    void (async () => {
      try {
        const p = await placeForkCopy({ size, read: (x, y) => r.read(x, y) }, dest);
        await cleanup();
        //  기다리던 게이트웨이가 그 사이 포기했다(abort) — 이번에 새로 만든 것만 치운다.
        if (job.aborted && p.created) await removeForkCopy(dest);
        else job.created = p.created;
        job.state = "done";
      } catch (e) {
        await cleanup();
        job.error = e instanceof Error ? e.message : String(e);
        job.state = "error";
      } finally { job.at = Date.now(); }
    })();
    return jobReply(job);
  }
  const offset = Number(a.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("복제 기록 받기: 위치가 잘못되었습니다");
  const buf = Buffer.from(String(a.data ?? ""), "base64");
  if (offset === 0) {
    //  새 받기 — 같은 표식의 지난 두기 결과를 잊는다(commit 이 그 결과를 이번 것인 양 돌려주지 않게).
    placeJobs.delete(stage);
    await sweepStages(dir);
    await fsp.writeFile(part, buf, { mode: 0o600, flag: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0) });
  } else {
    //  링크를 따라가지 않고 연 그 파일로 크기를 보고 이어 쓴다(확인과 쓰기 사이에 바꿔치기할 틈이 없다 — 격리 리뷰 2차).
    const fh = await fsp.open(part, fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0)).catch(() => null);
    if (!fh) throw new Error("복제 기록 받기: 덩어리 순서가 어긋났습니다 — 다시 복제해 주세요");
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size !== offset) throw new Error("복제 기록 받기: 덩어리 순서가 어긋났습니다 — 다시 복제해 주세요");
      await fh.write(buf);
    } finally { await fh.close().catch(() => undefined); }
  }
  return { ok: true, size: offset + buf.length };
}

/**
 * 게이트웨이 쪽 — 그 PC 가 기록을 다 둘 때까지 기다린다(status 를 묻는다). 끊기거나(gone) · 실패하거나 · 그 PC 가 다시 켜져 모르거나(unknown)
 *  · 너무 오래 걸리면 던진다(부르는 쪽이 abort 를 보낸다). 둔 자리와 «새로 만들었나» 를 돌려준다.
 */
export async function waitForkPlaced(ask: () => Promise<ForkStageReply | null | undefined>, o: {
  gone?: () => boolean; limitMs?: number; everyMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void>;
} = {}): Promise<{ file: string; created: boolean }> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = now() + (o.limitMs ?? 10 * 60_000);
  for (;;) {
    if (o.gone?.()) throw new Error("요청이 끊겼습니다");
    const r = await ask();
    if (r?.state === "done") return { file: String(r.file || ""), created: r.created === true };
    if (r?.state === "error") throw new Error(r.error || "그 컴퓨터가 기록을 두지 못했습니다");
    if (!r || r.state !== "running") throw new Error("그 컴퓨터가 기록을 두다 멈췄습니다(다시 켜졌을 수 있습니다)");
    if (now() > until) throw new Error("그 컴퓨터가 기록을 두는 데 너무 오래 걸립니다");
    await sleep(o.everyMs ?? 400);
  }
}

/**
 * 기록을 그 컴퓨터(노드)의 하네스 자리에 둔다 — 덩어리로 보내고, 다 두었다는 답을 받을 때까지 기다린다(복제 #5925 · AI 전환 #6520).
 *  경로는 보내지 않는다(meta 의 좌표로 그 컴퓨터가 셈한다). 실패하면 받던 조각을 치우고 던진다. abort 는 **이번에 새로 만든 것만** 치운다.
 */
export async function stageOnNode(
  rpc: (args: Record<string, unknown>) => Promise<unknown>, meta: Record<string, unknown>, src: ForkSource, o: { gone?: () => boolean } = {},
): Promise<{ file: string; abort: () => Promise<void> }> {
  const m = { ...meta, stage: crypto.randomBytes(12).toString("hex") };
  try {
    let offset = 0;
    for await (const chunk of forkSourceChunks(src, FORK_STAGE_CHUNK)) {
      await rpc({ ...m, offset, data: chunk.toString("base64") });
      offset += chunk.length;
    }
    //  두기는 그 PC 에서 비동기로 돈다 — 큰 기록이 RPC 시간을 넘겨도 «실패» 라 말해 놓고 사본이 남지 않게, 끝까지 기다린다(runForkStage 머리말).
    await rpc({ ...m, commit: true, total: src.size });
    const placed = await waitForkPlaced(() => rpc({ ...m, status: true }) as Promise<ForkStageReply>, { gone: o.gone ?? (() => false) });
    return { file: placed.file, abort: () => rpc({ ...m, abort: true }).then(() => undefined) };
  } catch (e) {
    //  받던 조각 · 이미 새로 둔 기록을 치운다. 그 PC 에 닿지 못하면 조각은 다음 받기의 청소가 치운다(sweepStages).
    await rpc({ ...m, abort: true }).catch(() => undefined);
    throw e;
  }
}
