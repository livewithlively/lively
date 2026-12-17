// #6174 — 못 쓰게 줄어든 tmux 창. 2026-12-13 운영: 한 세션의 창이 2칸 × 1줄인 채 21일 남아(붙은 클라이언트 0 · 캡처는 «…» 한 글자)
//  아웃박스가 입력창을 못 찾아 확인 글도 사람의 말도 «준비 안 됨» 으로 떨어졌다. 사양:
//   ① 못 쓰는 크기 통지는 받지 않는다(서버 · 화면이 같은 선). ② 붙은 클라이언트 없이 줄어든 창은 화면을 읽기 전에 되돌린다.
//  틀리면 티가 크다:
//   🔴 사람이 보고 있는 창을 되돌리면 — 그 사람 화면이 깨진다.
//   🔴 되돌린 뒤 window-size 를 manual 로 두면 — 그 뒤로 어떤 터미널을 붙여도 창이 크기를 따라오지 않는다.
//   🔴 정상 통지를 거르면 — 터미널 크기가 브라우저를 안 따라간다.
import { strict as assert } from "node:assert";
import test from "node:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  healTinyWindow, windowTooSmall, noticeUnusable, parseWindowFacts,
  WINDOW_MIN_COLS, WINDOW_MIN_ROWS, WINDOW_HEAL_COLS, WINDOW_HEAL_ROWS, NOTICE_MIN_COLS, NOTICE_MIN_ROWS, type WindowHealIo,
} from "./window-heal.js";
import { handleControlMsg } from "./terminal-pty.js";

/** 가짜 tmux — 사실 줄을 대본대로 주고, 받은 명령을 순서대로 적는다. */
function fake(facts: string | Error, o: { resizeThrows?: boolean } = {}): { io: WindowHealIo; cmds: string[][] } {
  const cmds: string[][] = [];
  const io: WindowHealIo = {
    tmux: async (args) => {
      cmds.push(args);
      if (args[0] === "display-message") { if (facts instanceof Error) throw facts; return facts; }
      if (args[0] === "resize-window" && o.resizeThrows) throw new Error("no such window");
      return "";
    },
    tmuxQuiet: async (args) => { cmds.push(args); },
  };
  return { io, cmds };
}

test("W1 붙은 클라이언트 0 · 2×1 — 크기를 되돌리고, 그 다음에 window-size 를 latest 로 되돌린다", async () => {
  const f = fake("0 2 1\n");
  assert.equal(await healTinyWindow("box-a", f.io), true);
  assert.deepEqual(f.cmds, [
    ["display-message", "-p", "-t", "box-a", "#{session_attached} #{window_width} #{window_height}"],
    ["resize-window", "-t", "box-a", "-x", String(WINDOW_HEAL_COLS), "-y", String(WINDOW_HEAL_ROWS)],
    ["set-window-option", "-t", "box-a", "window-size", "latest"],
  ]);
});
test("W2 정상 크기면 아무 명령도 보내지 않는다(사실 조회 한 번뿐)", async () => {
  for (const facts of ["0 120 40", "0 80 24", `0 ${WINDOW_MIN_COLS} ${WINDOW_MIN_ROWS}`]) {
    const f = fake(facts);
    assert.equal(await healTinyWindow("box-a", f.io), false, facts);
    assert.equal(f.cmds.length, 1, facts);
  }
});
test("W3 붙은 클라이언트가 있으면 2×1 이어도 건드리지 않는다 — 그 사람의 화면이다", async () => {
  for (const facts of ["1 2 1", "3 2 1"]) {
    const f = fake(facts);
    assert.equal(await healTinyWindow("box-a", f.io), false);
    assert.equal(f.cmds.length, 1);
  }
});
test("W4 경계 — 한 칸 · 한 줄이라도 모자라면 못 쓰는 크기다", async () => {
  assert.equal(windowTooSmall(WINDOW_MIN_COLS, WINDOW_MIN_ROWS), false);
  assert.equal(windowTooSmall(WINDOW_MIN_COLS - 1, WINDOW_MIN_ROWS), true);
  assert.equal(windowTooSmall(WINDOW_MIN_COLS, WINDOW_MIN_ROWS - 1), true);
  assert.equal(windowTooSmall(2000, 2000), false);
  assert.deepEqual([windowTooSmall(0, 0), windowTooSmall(-1, 40), windowTooSmall(NaN, 40), windowTooSmall("x", 40), windowTooSmall(80.5, 24)], [true, true, true, true, true]);
  assert.equal(await healTinyWindow("box-a", fake(`0 ${WINDOW_MIN_COLS - 1} 40`).io), true);
  assert.equal(await healTinyWindow("box-a", fake(`0 120 ${WINDOW_MIN_ROWS - 1}`).io), true);
});
test("W5 사실을 못 읽으면(던짐 · 모양이 다름) 아무것도 하지 않고 던지지도 않는다", async () => {
  for (const facts of [new Error("no server running"), "", "can't find session", "0 2", "a b c"]) {
    const f = fake(facts as string | Error);
    assert.equal(await healTinyWindow("box-a", f.io), false);
    assert.equal(f.cmds.filter((c) => c[0] !== "display-message").length, 0);
  }
  assert.equal(parseWindowFacts("0 2 1\n")?.cols, 2);
  assert.deepEqual(parseWindowFacts(" 1 120 40 "), { attached: 1, cols: 120, rows: 40 });
});
test("W6 크기 되돌리기가 실패해도 window-size 는 latest 로 되돌린다(굳었을 수 있다) · 되돌렸다고 답하지 않는다", async () => {
  const f = fake("0 2 1", { resizeThrows: true });
  assert.equal(await healTinyWindow("box-a", f.io), false);
  assert.deepEqual(f.cmds.at(-1), ["set-window-option", "-t", "box-a", "window-size", "latest"]);
});

// ── ① 터미널일 수 없는 크기의 통지는 받지 않는다 ───────────────────────────────────────────────────
const sentFor = (c: unknown, r: unknown): string[] => { const out: string[] = []; handleControlMsg((x) => { out.push(x); }, { t: "r", c, r }); return out; };
test("W7 서버 — 2×1 통지는 tmux 에 넘기지 않는다 · 폰의 좁고 낮은 화면(접힌 입력칸으로 서너 줄)은 종전대로 넘긴다", () => {
  assert.deepEqual(sentFor(2, 1), []);
  assert.deepEqual(sentFor(NOTICE_MIN_COLS - 1, 40), []);
  assert.deepEqual(sentFor(120, NOTICE_MIN_ROWS - 1), []);
  assert.deepEqual(sentFor(NOTICE_MIN_COLS, NOTICE_MIN_ROWS), [`refresh-client -C ${NOTICE_MIN_COLS}x${NOTICE_MIN_ROWS}`]);
  assert.deepEqual(sentFor(32, 3), ["refresh-client -C 32x3"], "폰 가로 · 키보드 올라온 화면");
  assert.deepEqual(sentFor(19, 4), ["refresh-client -C 19x4"], "되돌리기 선(20×5)보다 작아도 통지는 받는다");
  assert.deepEqual(sentFor(120, 40), ["refresh-client -C 120x40"]);
  assert.deepEqual(sentFor(5000, 5000), ["refresh-client -C 2000x2000"], "큰 값 자르기는 종전 그대로");
});
test("W8 두 선 — 통지를 거르는 선은 되돌리는 선보다 낮다(정상 통지를 거르지 않게) · 화면 쪽 판정은 바꾸지 않았다", () => {
  assert.ok(NOTICE_MIN_COLS < WINDOW_MIN_COLS && NOTICE_MIN_ROWS < WINDOW_MIN_ROWS);
  assert.deepEqual([noticeUnusable(2, 1), noticeUnusable(10, 2), noticeUnusable(9, 2), noticeUnusable(10, 1), noticeUnusable(NaN, 5), noticeUnusable(12.5, 5)], [true, false, true, true, true, true]);
  const src = readFileSync(new URL("../../web/standalone/terminal.ts", import.meta.url), "utf8");
  assert.match(src, /d\.cols > 0 && d\.rows > 0/, "fitMeasured 는 «쟀나» 만 본다 — 작은 크기를 화면에서 거르면 접힌 입력칸의 폰에서 xterm 과 tmux 가 어긋난다");
});

// ── 실물 tmux — 운영에서 일어난 일을 그대로 재현하고 되돌린다 ─────────────────────────────────────────
const TMUX = spawnSync("tmux", ["-V"], { encoding: "utf8" }).status === 0;
test("W9 실물 tmux — 2×1 을 통지하고 떠난 클라이언트가 남긴 창을 되돌리고, 그 뒤 붙은 클라이언트의 크기를 다시 따른다", { skip: !TMUX || process.platform === "win32" ? "tmux 없음" : false }, async () => {
  const L = `lvly-heal-${process.pid}`;
  const T = (...a: string[]): string => execFileSync("tmux", ["-L", L, "-f", "/dev/null", ...a], { encoding: "utf8" });
  const size = (): string => T("display-message", "-p", "-t", "s1", "#{window_width}x#{window_height} #{session_attached} #{window-size}").trim();
  const until = async (want: (s: string) => boolean): Promise<void> => {
    for (const end = Date.now() + 10_000; !want(size()) && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
  };
  // tmux 3.3a 는 붙기 전에 stdin 에 온 명령을 먼저 처리해 «no current client» 로 버린다 — %session-changed 를 보고 나서 보낸다.
  const client = async (line: string, applied: (s: string) => boolean): Promise<string> => {
    const c = spawn("tmux", ["-L", L, "-C", "attach", "-t", "s1"], { stdio: ["pipe", "pipe", "ignore"] });
    const gone = new Promise((r) => c.once("close", r));
    let out = "";
    let attachTimeout: NodeJS.Timeout | undefined;
    await new Promise<void>((r) => {
      c.stdout.on("data", (d: Buffer) => { out += d; if (out.includes("%session-changed")) r(); });
      c.once("close", () => r());
      attachTimeout = setTimeout(r, 10_000);
    });
    clearTimeout(attachTimeout);
    c.stdin.write(`${line}\n`);
    await until(applied);
    c.stdin.end();
    const killIfStuck = setTimeout(() => c.kill("SIGKILL"), 10_000);
    await gone;
    clearTimeout(killIfStuck);
    await until((s) => s.split(" ")[1] === "0");
    return out;
  };
  try {
    T("new-session", "-d", "-s", "s1", "-x", "120", "-y", "40", "sleep 600");
    T("set-window-option", "-t", "s1", "window-size", "latest");
    const control = await client("refresh-client -C 2x1", (s) => s.startsWith("2x1 "));
    assert.equal(size(), "2x1 0 latest", `재현 — 그 클라이언트가 떠난 뒤에도 창이 2×1 로 남는다(control 출력: ${control})`);
    const io: WindowHealIo = {
      tmux: async (args) => T(...args),
      tmuxQuiet: async (args) => { try { T(...args); } catch { /* 비치명 */ } },
    };
    assert.equal(await healTinyWindow("s1", io), true);
    assert.equal(size(), `${WINDOW_HEAL_COLS}x${WINDOW_HEAL_ROWS} 0 latest`, "크기가 돌아오고 window-size 는 latest 다");
    assert.equal(await healTinyWindow("s1", io), false, "한 번 되돌린 창은 다시 건드리지 않는다");
    await client("refresh-client -C 100x30", (s) => s.startsWith("100x30 "));
    assert.equal(size().split(" ")[0], "100x30", "그 뒤 붙은 클라이언트의 통지를 다시 따른다(manual 로 굳지 않았다)");
  } finally {
    try { T("kill-server"); } catch { /* 이미 없음 */ }
  }
});
