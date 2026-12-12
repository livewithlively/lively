// 못 쓰게 줄어든 tmux 창을 되돌린다 (#6174).
//
// ── 무슨 일이 있었나 (2026-12-13 운영 실측) ────────────────────────────────────────────────────────
//  세션 «깃헙 이슈 1644…» 의 창이 **2칸 × 1줄** 인 채 21일 남아 있었다. 붙은 클라이언트는 0. 화면 캡처는 «…» 한 글자였다.
//  웹 터미널이 접힌 칸 안에서 fit 을 재면 2×1 같은 값이 «잰 값» 으로 나오고(0 보다 크다), 그걸 통지하면 window-size latest 인
//  tmux 가 창 전체를 그 크기로 줄인다. 그 클라이언트가 떠난 뒤에도 창은 그 크기로 남는다(붙은 클라이언트가 없으면 다시 재지 않는다).
//  그 뒤 **화면을 읽어 판정하는 것이 전부 눈이 먼다**: 아웃박스는 입력창을 못 찾아 «준비 안 됨» 으로 30분 재시도하다 실패하고
//  (사람이 대화창에서 보낸 말 · 종료 규칙의 확인 글 모두), 종료 규칙의 끄기 직전 화면 재확인도 한 글자만 본다.
//
// ── 두 겹 ───────────────────────────────────────────────────────────────────────────────────────
//  ① 터미널일 수 없는 크기(10칸 미만 · 2줄 미만)의 통지는 서버가 받지 않는다 — terminal-pty.ts handleControlMsg.
//     ⚠ 이 선은 일부러 낮다. 폰은 «입력칸 접기» 로 보이는 줄이 서너 줄까지 줄 수 있고(web/standalone/terminal.ts foldRows), 화면이 잰 값을
//      화면 쪽에서 거르면 xterm 과 tmux 의 크기가 어긋난 채 남는다(격리 리뷰) — 그래서 화면(fitMeasured)은 고치지 않았다.
//  ② 이미 줄어든 창은 화면을 읽기 직전에 되돌린다(이 모듈) — 아웃박스 배달 · 종료 규칙의 화면 읽기 앞. 붙은 클라이언트가 없을 때만이라
//     되돌려도 깨질 화면이 없다 — 그래서 이쪽 선(20칸 · 5줄)은 ① 보다 높다(하네스 화면이 읽히는 크기의 어림값이다).
//     매니지드에서 게이트웨이의 tmux 와 사람이 붙는 자리는 같은 서버다(둘 다 그 세션 컨테이너의 tmux 로 중계된다 — tmux-route).
//
// ── 되돌리는 법 (tmux 3.6a 격리 소켓 실측 2026-12-13) ───────────────────────────────────────────────
//  `resize-window -x W -y H` 는 그 창의 window-size 를 manual 로 굳힌다 — 그대로 두면 이후 클라이언트의 크기 통지가 통째로 무력해진다
//  (tmux-exec.ts ensureSessionOpts 머리말이 이 명령을 안 쓰는 이유다). 곧바로 `window-size latest` 로 되돌리면 크기는 남고
//  다음에 붙은 클라이언트의 통지를 다시 따른다(2×1 → 120×40 → latest → 100×30 통지에 100×30 확인).
//  ⚠ 붙은 클라이언트가 있으면 건드리지 않는다 — 그 크기는 그 사람의 화면이다(① 이 새 통지를 막는다). 조회와 되돌리기 사이에 사람이
//   붙는 경합은 남는다 — 그 사람의 창이 잠깐 120×40 이 됐다가, latest 로 돌아간 뒤 제 통지에 다시 맞춰진다.
//  ⚠ `-t <세션 id>` 는 그 세션의 현재 창 하나를 본다(라이블리 세션은 창이 하나다).
import { tmux, tmuxQuiet } from "./tmux-exec.js";
import { logger } from "../log.js";

/** ② 붙은 클라이언트 없이 이보다 작은 창은 되돌린다 — 하네스 화면(입력창 · 질문)이 읽히는 크기의 어림값이다. */
export const WINDOW_MIN_COLS = 20;
export const WINDOW_MIN_ROWS = 5;
/** ① 이보다 작은 크기 통지는 받지 않는다 — 터미널일 수 없는 크기(접힌 칸에서 잰 2×1 따위)만 거른다. */
export const NOTICE_MIN_COLS = 10;
export const NOTICE_MIN_ROWS = 2;
/** 되돌릴 크기 — 다음에 붙는 클라이언트가 제 크기로 다시 맞춘다. */
export const WINDOW_HEAL_COLS = 120;
export const WINDOW_HEAL_ROWS = 40;
/** 되돌린 뒤 하네스가 화면을 다시 그리기를 기다리는 시간. */
export const WINDOW_HEAL_SETTLE_MS = 1_200;

/** (순수) 화면을 읽을 수 없는 크기인가 — 정수가 아니거나 0 이하도 «못 쓰는 크기» 다. */
export function windowTooSmall(cols: unknown, rows: unknown): boolean {
  const c = Number(cols), r = Number(rows);
  if (!Number.isInteger(c) || !Number.isInteger(r)) return true;
  return c < WINDOW_MIN_COLS || r < WINDOW_MIN_ROWS;
}

/** (순수) ① 받지 않을 크기 통지인가 — 정수가 아니거나 터미널일 수 없는 크기. */
export function noticeUnusable(cols: unknown, rows: unknown): boolean {
  const c = Number(cols), r = Number(rows);
  if (!Number.isInteger(c) || !Number.isInteger(r)) return true;
  return c < NOTICE_MIN_COLS || r < NOTICE_MIN_ROWS;
}

/** (순수) `#{session_attached} #{window_width} #{window_height}` 한 줄 → 사실. 모양이 다르면 null. */
export function parseWindowFacts(line: string): { attached: number; cols: number; rows: number } | null {
  const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(String(line ?? ""));
  if (!m) return null;
  return { attached: Number(m[1]), cols: Number(m[2]), rows: Number(m[3]) };
}

export interface WindowHealIo {
  /** 던질 수 있는 tmux — 사실 조회 · 크기 되돌리기 */
  tmux: (args: string[]) => Promise<string>;
  /** 실패를 삼키는 tmux — window-size 되돌리기(크기 되돌리기가 실패했어도 보낸다) */
  tmuxQuiet: (args: string[]) => Promise<void>;
}

/**
 * 붙은 클라이언트가 없는데 못 쓰는 크기로 줄어든 창을 되돌린다. **절대 던지지 않는다**(화면 읽기의 앞 걸음이다 — 실패하면 종전과 같다).
 *  @returns 되돌렸으면 true(부르는 쪽이 WINDOW_HEAL_SETTLE_MS 만큼 기다린 뒤 화면을 읽는다)
 */
export async function healTinyWindow(id: string, io: WindowHealIo = { tmux, tmuxQuiet }): Promise<boolean> {
  let facts: ReturnType<typeof parseWindowFacts>;
  try { facts = parseWindowFacts(await io.tmux(["display-message", "-p", "-t", id, "#{session_attached} #{window_width} #{window_height}"])); }
  catch { return false; }
  if (!facts || facts.attached > 0 || !windowTooSmall(facts.cols, facts.rows)) return false;
  let resized = true;
  try { await io.tmux(["resize-window", "-t", id, "-x", String(WINDOW_HEAL_COLS), "-y", String(WINDOW_HEAL_ROWS)]); }
  catch { resized = false; }
  //  resize-window 가 굳힌 manual 을 푼다 — 실패했더라도 보낸다(굳었을 수 있다 · latest 는 원래 값이라 해가 없다).
  await io.tmuxQuiet(["set-window-option", "-t", id, "window-size", "latest"]);
  if (resized) logger.info({ id, was: `${facts.cols}x${facts.rows}`, now: `${WINDOW_HEAL_COLS}x${WINDOW_HEAL_ROWS}` }, "줄어든 창을 되돌렸다(#6174 — 붙은 클라이언트 0 · 화면을 읽기 전)");
  return resized;
}
