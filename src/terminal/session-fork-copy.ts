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
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { LivelyUser } from "../context.js";
import { MEMBER_HOME_BASE, profileConfigDir } from "./profiles.js";
import { memberMkdir, memberMv, memberRm, memberWriteFrom } from "./terminal-member-fs.js";
import { FORK_COPY_MAX_BYTES } from "./session-fork.js";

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
 */
export function forkHomes(user: LivelyUser, osUser: string | null): { claudeRoot: string; codexHome: string } {
  if (osUser) {
    const home = path.join(MEMBER_HOME_BASE, osUser);
    return { claudeRoot: path.join(home, ".claude"), codexHome: path.join(home, ".codex") };
  }
  const home = process.env.HOME || os.homedir();
  return {
    claudeRoot: process.env.LIVELY_MULTIPROFILE !== "0" ? profileConfigDir(user) : path.join(home, ".claude"),
    codexHome: path.join(home, ".codex"),
  };
}

/** 임시 파일 이름 — 하네스의 파일 규약(`*.jsonl` · `rollout-*.jsonl`)에 안 걸리게 꼬리를 바꾼다. */
const tmpOf = (file: string): string => `${file}.lively-fork-${crypto.randomBytes(4).toString("hex")}.tmp`;

/** 원본을 dest.file 로 복사한다(임시 파일 → 옮기기). 실패하면 임시 파일을 치우고 던진다. */
export async function writeForkCopy(src: ForkSource, dest: { osUser: string | null; file: string }): Promise<void> {
  if (src.size > FORK_COPY_MAX_BYTES) throw new Error(`대화 기록이 너무 큽니다(${Math.round(src.size / 1024 / 1024)}MB)`);
  const dir = path.dirname(dest.file);
  const tmp = tmpOf(dest.file);
  if (dest.osUser) {
    const osUser = dest.osUser;
    await memberMkdir(osUser, dir);
    try {
      await memberWriteFrom(osUser, tmp, Readable.from(forkSourceChunks(src)), FORK_COPY_MAX_BYTES);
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
