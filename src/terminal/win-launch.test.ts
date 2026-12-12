// #6137 — Windows(psmux) 노드 세션 실행 파일 해소. 실측 배치(갤럭시북 DESKTOP-FV3N2JJ, npm 으로 깐 claude)를 그대로 옮겼다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveWinLaunchArgv, whichWin, type WinLaunchFs } from "./win-launch.js";

const NPM = "C:\\Users\\USER\\AppData\\Roaming\\npm";
const LOCAL = "C:\\Users\\USER\\.local\\bin";
const NODEDIR = "C:\\Program Files\\nodejs";
const SYS = "C:\\Windows\\system32";

// npm/cmd-shim 이 실제로 쓰는 두 모양(lib/index.js writeShim_)
const HEAD = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n";
const exeShim = (rel: string) => `${HEAD}"%dp0%\\${rel}"   %*\r\n`;
const nodeShim = (rel: string) => `${HEAD}\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*\r\n`;
const CLAUDE_EXE = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
const CLAUDE_JS = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;

function vfs(files: Record<string, string>): WinLaunchFs {
  const norm = (p: string) => p.toLowerCase();   // Windows 파일 시스템은 대소문자를 가리지 않는다
  const m = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  return { isFile: (p) => m.has(norm(p)), readText: (p) => m.get(norm(p)) ?? null };
}
const env = (...dirs: string[]) => ({ PATH: dirs.join(";"), PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.JS" });
const ARGS = ["--model", "opus", "--settings", "{\"theme\":\"light\"}"];

// 갤럭시북 배치: npm 폴더에 sh 스크립트 `claude` · `claude.cmd` · `claude.ps1` 이 나란히, 진짜는 패키지 안의 claude.exe
const npmClaude = {
  [`${NPM}\\claude`]: "#!/bin/sh\nexec \"$basedir/node_modules/@anthropic-ai/claude-code/bin/claude.exe\" \"$@\"\n",
  [`${NPM}\\claude.cmd`]: exeShim("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"),
  [`${NPM}\\claude.ps1`]: "# pwsh shim",
  [CLAUDE_EXE]: "MZ",
};

test("① 실측 재현 — npm 으로 깐 claude: 확장자 없는 sh 스크립트가 아니라 셰임이 가리키는 claude.exe 로 띄운다", () => {
  const out = resolveWinLaunchArgv(["claude", ...ARGS], env(SYS, NPM), vfs(npmClaude));
  assert.deepEqual(out, [CLAUDE_EXE, ...ARGS]);
  assert.notEqual(out[0], `${NPM}\\claude`, "os error 193 을 낸 그 파일이면 안 된다");
});

test("② 확장자 없는 파일은 이름 해소 후보가 아니다(PATHEXT 만)", () => {
  assert.equal(whichWin("claude", env(NPM), vfs({ [`${NPM}\\claude`]: "#!/bin/sh" })), null);
});

test("③ 네이티브 설치(claude.exe)가 PATH 앞이면 그것 — 기존에 되던 PC 는 같은 프로그램이 뜬다", () => {
  const fs = vfs({ ...npmClaude, [`${LOCAL}\\claude.exe`]: "MZ" });
  assert.deepEqual(resolveWinLaunchArgv(["claude", ...ARGS], env(LOCAL, NPM), fs), [`${LOCAL}\\claude.exe`, ...ARGS]);
});

test("④ PATH 순서가 이긴다 — npm 폴더가 앞이면 npm 쪽 claude.exe", () => {
  const fs = vfs({ ...npmClaude, [`${LOCAL}\\claude.exe`]: "MZ" });
  assert.deepEqual(resolveWinLaunchArgv(["claude"], env(NPM, LOCAL), fs), [CLAUDE_EXE]);
});

test("⑤ 한 폴더 안에선 PATHEXT 순서 — .exe 가 .cmd 보다 먼저", () => {
  const fs = vfs({ ...npmClaude, [`${NPM}\\claude.exe`]: "MZ" });
  assert.deepEqual(resolveWinLaunchArgv(["claude"], env(NPM), fs), [`${NPM}\\claude.exe`]);
});

test("⑥ node 스크립트 셰임(옛 claude-code·codex 류) — PATH 의 node.exe 로 스크립트를 띄운다", () => {
  const fs = vfs({ [`${NPM}\\claude.cmd`]: nodeShim("node_modules\\@anthropic-ai\\claude-code\\cli.js"), [CLAUDE_JS]: "//", [`${NODEDIR}\\node.exe`]: "MZ" });
  assert.deepEqual(resolveWinLaunchArgv(["claude", "-c"], env(NPM, NODEDIR), fs), [`${NODEDIR}\\node.exe`, CLAUDE_JS, "-c"]);
});

test("⑦ node 스크립트 셰임 옆에 node.exe 가 있으면 그것(셰임 자신의 IF EXIST 규칙)", () => {
  const fs = vfs({ [`${NPM}\\claude.cmd`]: nodeShim("node_modules\\@anthropic-ai\\claude-code\\cli.js"), [CLAUDE_JS]: "//", [`${NPM}\\node.exe`]: "MZ", [`${NODEDIR}\\node.exe`]: "MZ" });
  assert.deepEqual(resolveWinLaunchArgv(["claude"], env(NPM, NODEDIR), fs), [`${NPM}\\node.exe`, CLAUDE_JS]);
});

test("⑧ 풀 수 없으면 입력 그대로(종전 동작) — 낯선 .cmd · 대상 파일 없음 · node 없음 · 못 찾음", () => {
  const cases: Array<[string, string, Record<string, string>]> = [
    ["낯선 .cmd(셰임 모양 아님)", "cursor-agent", { [`${LOCAL}\\cursor-agent.cmd`]: "@echo off\r\npowershell -File \"%~dp0cursor-agent.ps1\" %*\r\n" }],
    ["셰임 대상 exe 가 디스크에 없음", "claude", { [`${NPM}\\claude.cmd`]: exeShim("node_modules\\x\\claude.exe") }],
    ["node 스크립트인데 node.exe 없음", "claude", { [`${NPM}\\claude.cmd`]: nodeShim("node_modules\\x\\cli.js"), [`${NPM}\\node_modules\\x\\cli.js`]: "//" }],
    ["아무 데도 없음", "claude", {}],
  ];
  for (const [what, head, files] of cases) {
    assert.deepEqual(resolveWinLaunchArgv([head, "x"], env(NPM, LOCAL), vfs(files)), [head, "x"], what);
  }
});

test("⑨ 이미 경로인 첫 칸·빈 argv 는 손대지 않는다", () => {
  const fs = vfs(npmClaude);
  assert.deepEqual(resolveWinLaunchArgv(["C:\\tools\\claude", "-c"], env(NPM), fs), ["C:\\tools\\claude", "-c"]);
  assert.deepEqual(resolveWinLaunchArgv(["./claude"], env(NPM), fs), ["./claude"]);
  assert.deepEqual(resolveWinLaunchArgv([], env(NPM), fs), []);
});

test("⑩ 환경 키 대소문자(Path) · PATHEXT 없음 → 기본값 · 빈 칸/따옴표 친 PATH 항목", () => {
  const fs = vfs(npmClaude);
  assert.deepEqual(resolveWinLaunchArgv(["claude"], { Path: `;"${NPM}";` }, fs), [CLAUDE_EXE]);
});

test("⑪ 빈 pane(cmd.exe /K)은 System32 의 cmd.exe 로 — 인자는 그대로", () => {
  const fs = vfs({ [`${SYS}\\cmd.exe`]: "MZ" });
  assert.deepEqual(resolveWinLaunchArgv(["cmd.exe", "/K"], env(SYS), fs), [`${SYS}\\cmd.exe`, "/K"]);
});

test("⑫ 배선 — 세션 생성의 Windows pane 명령이 이 해소를 거친다(맨 이름을 psmux 에 그대로 넘기지 않는다)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../src/terminal/sessions.ts", import.meta.url), "utf8");
  const at = src.indexOf("args.push(...paneLaunchArgv(");
  assert.ok(at > 0, "pane 명령 자리가 있다");
  const before = src.slice(Math.max(0, at - 600), at);
  assert.match(before, /process\.platform === "win32" \? resolveWinLaunchArgv\(launch, process\.env, winLaunchFs\)/);
  assert.match(src.slice(at, at + 80), /paneLaunchArgv\(paneArgv, /, "해소한 argv 를 넘긴다");
});
