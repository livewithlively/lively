// #6218 — 노드가 «이 PC 에 지금 깔린 AI» 를 다시 아는 판정(harness-path.ts)의 사양 표.
//  사고: 앱의 처음 설정은 노드를 먼저 켜고(AI 없음 → hello «셸만») AI 를 나중에 깐다. 노드는 붙을 때 한 번만 재서 알렸고,
//   윈도우 에이전트의 PATH 는 뜰 때의 스냅샷이라 claude(~/.local/bin) · codex(%LOCALAPPDATA%\Programs\OpenAI\Codex\bin) 를 몰랐다
//   → 홈이 그 컴퓨터를 «AI를 못 찾음» 으로 잠그고 «자동» 을 중앙으로 풀었다(원준 2026-12-14).
//  윈도우 경우도 여기서(맥·리눅스 CI) 잰다 — 판정이 platform 을 인자로 받는 순수 함수다. 실물(번들을 띄워 보는) 시험은 harness-recheck.test.ts.
// 실행: npm run build && node dist/node/harness-path.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  decodeConsole, envGet, expandWinVars, freshPath, mergeReported, newlyPresent,
  presentBins, regPathValue, setEnvPath, vendorBinDirs,
} from "./harness-path.js";

const WHOME = "C:\\Users\\wonjoon";
const WENV = { LOCALAPPDATA: "C:\\Users\\wonjoon\\AppData\\Local", APPDATA: "C:\\Users\\wonjoon\\AppData\\Roaming" };
const CLAUDE_DIR = "C:\\Users\\wonjoon\\.local\\bin";
const CODEX_DIR = "C:\\Users\\wonjoon\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin";
const has = (set: string[]) => (p: string): boolean => set.includes(p);

// ── 설치 자리 ────────────────────────────────────────────────────────────────────
test("V1 윈도우 — claude · codex 의 공급사 설치 자리를 본다(사고의 두 자리) · npm 전역도", () => {
  const dirs = vendorBinDirs(WHOME, WENV, "win32");
  assert.ok(dirs.includes(CLAUDE_DIR), dirs.join("\n"));
  assert.ok(dirs.includes(CODEX_DIR), dirs.join("\n"));
  assert.ok(dirs.includes("C:\\Users\\wonjoon\\AppData\\Roaming\\npm"), "npm 전역(윈도우 opencode)");
});

test("V2 윈도우 — LOCALAPPDATA 가 env 에 없으면 홈 아래 기본 자리로 편다 · 이름은 대소문자를 안 가린다", () => {
  assert.ok(vendorBinDirs(WHOME, {}, "win32").includes(CODEX_DIR));
  assert.ok(vendorBinDirs(WHOME, { LocalAppData: "D:\\L" }, "win32").includes("D:\\L\\Programs\\OpenAI\\Codex\\bin"));
});

test("V3 ★ 설치 자리 목록이 kit 하네스 표(install.*.binDir)를 빠짐없이 덮는다 — 표에 자리를 더하고 여기 안 더하면 그 AI 는 다시 «못 찾음» 이 된다", async () => {
  //  kit/ 은 tsconfig rootDir(src) 밖이라 런타임 동적 import(src/org/canary/judge.test.ts 와 같은 패턴).
  const kit = path.join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "kit", "hooks", "harness-registry.mjs");
  const { HARNESS_IDS, installPlanFor } = await import(pathToFileURL(kit).href) as {
    HARNESS_IDS: string[]; installPlanFor: (id: string, o: Record<string, unknown>) => { binDir?: string | null } | null;
  };
  //  표의 join 은 **도는 OS** 의 구분자를 쓴다(맥에서 윈도우 자리를 물으면 `C:\…\Local/Programs/…`) — 구분자 · 대소문자를 접어 비교한다.
  const norm = (p: string): string => p.replace(/\\/g, "/").toLowerCase();
  const holes: string[] = [];
  let checked = 0;
  for (const [platform, home, env] of [["darwin", "/Users/w", {}], ["linux", "/home/w", {}], ["win32", WHOME, WENV]] as const) {
    const mine = new Set(vendorBinDirs(home, env, platform).map(norm));
    for (const id of HARNESS_IDS) {
      const bin = installPlanFor(id, { platform, homeDir: home, env })?.binDir;
      if (!bin) continue;
      checked++;
      if (!mine.has(norm(bin))) holes.push(`${platform}/${id} → ${bin}`);
    }
  }
  assert.ok(checked >= 10, `배선 — 표에서 자리를 실제로 읽었다(${checked}칸)`);
  assert.deepEqual(holes, [], `표에는 있는데 노드가 안 보는 설치 자리:\n  ${holes.join("\n  ")}`);
});

// ── PATH 다시 만들기 ─────────────────────────────────────────────────────────────
test("P1 ★ 윈도우 — 레지스트리 사용자 PATH 에 새로 생긴 설치 자리를 붙인다(사고 재현: 에이전트는 설치 전 PATH 를 쥐고 있었다) · 지금 PATH 는 그대로, 새 자리만 맨 뒤에", () => {
  const current = "C:\\Windows\\system32;C:\\Windows;C:\\Users\\wonjoon\\.lively\\bin";
  const machine = "C:\\Windows\\system32;C:\\Windows";
  const user = `${CLAUDE_DIR};${CODEX_DIR};C:\\Users\\wonjoon\\.lively\\bin`;
  const got = freshPath({ current, machine, user, vendor: [], exists: () => true, platform: "win32" });
  assert.equal(got, `${current};${CLAUDE_DIR};${CODEX_DIR}`);
});

test("P2 ★ 붙일 것이 없으면 지금 값 그대로(글자 하나 안 바뀜) — 대소문자 · 끝 빗금 · 빗금 방향만 다른 자리는 이미 있는 자리다", () => {
  const current = "c:\\windows\\System32\\;C:/Users/wonjoon/.local/bin";
  const got = freshPath({ current, machine: "C:\\Windows\\System32", user: CLAUDE_DIR, vendor: [], exists: () => true, platform: "win32" });
  assert.equal(got, current);
});

test("P3 ★ 레지스트리를 못 읽어도(둘 다 null) 설치 자리에 있으면 붙는다 — 있는 폴더만, 맨 뒤에", () => {
  const got = freshPath({
    current: "C:\\Windows", machine: null, user: null,
    vendor: vendorBinDirs(WHOME, WENV, "win32"), exists: has([CLAUDE_DIR, CODEX_DIR]), platform: "win32",
  });
  assert.equal(got, `C:\\Windows;${CLAUDE_DIR};${CODEX_DIR}`);
});

test("P4 맥 · 리눅스 — 지금 PATH 뒤에 있는 설치 자리만 붙인다(사람이 정한 순서를 앞지르지 않는다) · 이미 있으면(끝 빗금만 달라도) 그대로", () => {
  const vendor = vendorBinDirs("/Users/w", {}, "darwin");
  const got = freshPath({ current: "/opt/homebrew/bin:/usr/bin", vendor, exists: has(["/Users/w/.local/bin"]), platform: "darwin" });
  assert.equal(got, "/opt/homebrew/bin:/usr/bin:/Users/w/.local/bin");
  const same = freshPath({ current: "/Users/w/.local/bin/:/usr/bin", vendor, exists: has(["/Users/w/.local/bin"]), platform: "darwin" });
  assert.equal(same, "/Users/w/.local/bin/:/usr/bin", "끝 빗금만 다른 같은 자리를 또 붙이면 안 된다");
});

test("P5 맥 · 리눅스 — 레지스트리 값은 쓰지 않는다(윈도우 전용) · 대소문자가 다른 자리는 다른 자리다", () => {
  assert.equal(freshPath({ current: "/usr/bin", machine: "/evil", user: "/evil2", vendor: [], exists: () => true, platform: "linux" }), "/usr/bin");
  assert.equal(freshPath({ current: "/A", vendor: ["/a"], exists: () => true, platform: "linux" }), "/A:/a");
});

test("P6 못 푼 한글 경로(U+FFFD)는 붙이지 않고 영문 자리는 붙인다 — 한국어 윈도우의 reg.exe 는 cp949 로 답한다", () => {
  const got = freshPath({ current: "C:\\Windows", machine: null, user: "C:\\Users\\\uFFFD\uFFFD\\.local\\bin;D:\\tools", vendor: [], exists: () => true, platform: "win32" });
  assert.equal(got, "C:\\Windows;D:\\tools");
});

test("P7 ★ 이미 잘 돌던 노드는 아무것도 안 바뀐다 — 지금 PATH 의 중복 · 빈 항목(POSIX 에선 «지금 폴더») · 순서를 정리하지 않는다", () => {
  const posix = "/usr/bin::/usr/bin:/opt/homebrew/bin:";
  assert.equal(freshPath({ current: posix, vendor: ["/usr/bin"], exists: () => true, platform: "darwin" }), posix);
  const win = "C:\\Windows;;c:\\windows;C:\\Users\\wonjoon\\.local\\bin;";
  assert.equal(freshPath({ current: win, machine: "C:\\Windows", user: CLAUDE_DIR, vendor: [CLAUDE_DIR], exists: () => true, platform: "win32" }), win);
});

test("P8 지금 PATH 가 비었으면 붙일 자리만", () => {
  assert.equal(freshPath({ current: "", vendor: ["/h/.local/bin"], exists: () => true, platform: "linux" }), "/h/.local/bin");
});

// ── 레지스트리 출력 ──────────────────────────────────────────────────────────────
test("R1 reg.exe 출력에서 PATH 값 — 값에 빈칸이 있어도 끝까지(REG_EXPAND_SZ · REG_SZ) · 오류문 · 비슷한 이름은 null", () => {
  const out = "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\.local\\bin;C:\\Program Files\\nodejs\\\r\n\r\n";
  assert.equal(regPathValue(out), "%USERPROFILE%\\.local\\bin;C:\\Program Files\\nodejs\\");
  assert.equal(regPathValue("    Path    REG_SZ    C:\\a b\\c"), "C:\\a b\\c");
  assert.equal(regPathValue("ERROR: The system was unable to find the specified registry key or value."), null);
  assert.equal(regPathValue("    PathExt    REG_SZ    .COM;.EXE"), null, "이름이 Path 로 시작할 뿐인 값은 아니다");
});

test("R2 %VAR% 는 env 로 편다 — 윈도우 이름은 대소문자를 안 가리고, 모르는 이름은 그대로 둔다", () => {
  assert.equal(expandWinVars("%USERPROFILE%\\.local\\bin;%NOPE%\\x", { UserProfile: WHOME }), `${CLAUDE_DIR};%NOPE%\\x`);
});

test("R3 콘솔 바이트 — UTF-8 이면 그대로, cp949(한국어 윈도우 기본)면 그것으로 푼다", () => {
  const ko = "C:\\Users\\상민\\.local\\bin";
  assert.equal(decodeConsole(Buffer.from(ko, "utf8")), ko);
  //  «상민» 의 cp949 바이트(BBF3 B9CE) — 한국어 윈도우 콘솔이 내는 모양 그대로.
  const cp949 = Buffer.concat([Buffer.from("C:\\Users\\"), Buffer.from([0xbb, 0xf3, 0xb9, 0xce]), Buffer.from("\\.local\\bin")]);
  assert.equal(decodeConsole(cp949), ko);
  assert.equal(decodeConsole("이미 글"), "이미 글");
});

// ── env 의 PATH 쓰기 ─────────────────────────────────────────────────────────────
test("E1 ★ 윈도우 env 사본은 키가 `Path` — 그 키를 바꾸고 `PATH` 를 새로 만들지 않는다(둘이 겹치면 자식이 어느 쪽을 볼지 모른다)", () => {
  const env: Record<string, string | undefined> = { Path: "C:\\old", TEMP: "C:\\t" };
  setEnvPath(env, "C:\\new", "win32");
  assert.deepEqual(Object.keys(env).filter((k) => k.toUpperCase() === "PATH"), ["Path"]);
  assert.equal(env.Path, "C:\\new");
  assert.equal(env.TEMP, "C:\\t", "다른 변수는 그대로");
  const both: Record<string, string | undefined> = { Path: "a", PATH: "b" };
  setEnvPath(both, "c", "win32");
  assert.equal(Object.keys(both).filter((k) => k.toUpperCase() === "PATH").length, 1, "겹친 꼴은 하나로 접는다");
  assert.equal(envGet(both, "PATH", "win32"), "c");
});

test("E2 맥 · 리눅스 — `PATH` 만 만진다(대소문자가 다른 변수는 남의 것)", () => {
  const env: Record<string, string | undefined> = { PATH: "/old", Path: "keep" };
  setEnvPath(env, "/new", "linux");
  assert.deepEqual({ PATH: env.PATH, Path: env.Path }, { PATH: "/new", Path: "keep" });
  assert.equal(envGet(env, "path", "linux"), undefined, "POSIX 이름은 대소문자를 가린다");
});

// ── 실행 파일이 보이나 ───────────────────────────────────────────────────────────
const WANT = [{ key: "claude", bin: "claude" }, { key: "codex", bin: "codex" }, { key: "shell", bin: "" }];

test("B1 ★ 윈도우 — 설치 자리의 claude.exe · codex.exe 가 보이면 그 AI 를 다시 잴 까닭이 된다(셸은 실행 파일이 없다)", () => {
  const got = presentBins(WANT, [CLAUDE_DIR, CODEX_DIR], has([`${CLAUDE_DIR}\\claude.exe`, `${CODEX_DIR}\\codex.exe`]), "win32");
  assert.deepEqual(got, ["claude", "codex"]);
});

test("B2 윈도우 — cmd 가 이름만으로 못 띄우는 셰임(.ps1 · 확장자 없는 sh)은 세지 않는다 · .cmd 는 센다(npm 전역)", () => {
  const npm = "C:\\Users\\wonjoon\\AppData\\Roaming\\npm";
  assert.deepEqual(presentBins(WANT, [npm], has([`${npm}\\codex`, `${npm}\\codex.ps1`]), "win32"), []);
  assert.deepEqual(presentBins(WANT, [npm], has([`${npm}\\codex.cmd`]), "win32"), ["codex"]);
});

test("B3 맥 · 리눅스 — 확장자 없는 이름 그대로", () => {
  assert.deepEqual(presentBins(WANT, ["/Users/w/.local/bin"], has(["/Users/w/.local/bin/claude"]), "darwin"), ["claude"]);
  assert.deepEqual(presentBins(WANT, ["/Users/w/.local/bin"], has(["/Users/w/.local/bin/claude.exe"]), "darwin"), []);
});

test("B4 파일 확인이 던져도(권한) 그 자리만 «없음» 으로 본다", () => {
  const boom = (p: string): boolean => { if (p.includes("bad")) throw new Error("EACCES"); return p === "/ok/claude"; };
  assert.deepEqual(presentBins(WANT, ["/bad", "/ok"], boom, "linux"), ["claude"]);
});

// ── 알린 목록 ───────────────────────────────────────────────────────────────────
const ORDER = ["claude", "codex", "opencode", "antigravity", "cursor", "grok", "shell"];

test("M1 ★ 새로 찾은 AI 를 더한다 — 카탈로그 순서로(같은 내용 = 같은 배열이라 «바뀌었나» 를 글자로 비교한다)", () => {
  assert.deepEqual(mergeReported(["shell"], ["codex", "claude"], ORDER), ["claude", "codex", "shell"]);
});

test("M2 ★ 경계 — 새로 찾은 것이 0개면 목록 그대로(한 번의 --version 실패로 알린 AI 를 빼지 않는다)", () => {
  assert.deepEqual(mergeReported(["claude", "shell"], [], ORDER), ["claude", "shell"]);
});

test("M3 카탈로그에 없는 키(옛 번들의 보고)는 뒤에 그대로 둔다", () => {
  assert.deepEqual(mergeReported(["shell", "zzz"], ["claude"], ORDER), ["claude", "shell", "zzz"]);
});

test("N1 새로 보인 것만 — 이미 본 것은 다시 잴 까닭이 아니다", () => {
  assert.deepEqual(newlyPresent(["claude", "codex"], ["claude"]), ["codex"]);
  assert.deepEqual(newlyPresent([], ["claude"]), []);
});
