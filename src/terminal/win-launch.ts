// Windows(psmux) 노드 세션의 실행 파일을 **바로 띄울 수 있는 절대 경로**로 푼다 (#6137) — 순수(파일 읽기는 주입).
//
//  왜: psmux 는 pane 명령의 맨 이름(`claude`)을 PATH 에서 찾을 때 **확장자 없는 파일을 먼저 집는다**
//   (#3982 머리말의 «실행 가능성이 아니라 파일 존재만 본다» 와 같은 부류). npm 으로 claude 를 깐 PC 는
//   `%APPDATA%\npm` 에 `claude`(POSIX sh 스크립트) · `claude.cmd` · `claude.ps1` 이 나란히 있어서,
//   psmux 가 그 sh 스크립트를 CreateProcessW 로 띄우려다 os error 193(«올바른 Win32 응용 프로그램이 아닙니다»)
//   으로 세션 생성이 통째로 실패했다. 실측 2026-12-12 갤럭시북(DESKTOP-FV3N2JJ) — 노드는 연결·온라인인데
//   [세션 열기]만 매번 실패. 네이티브 설치(`~\.local\bin\claude.exe`)인 PC 는 같은 자리에 sh 스크립트가
//   없어서 지금까지 드러나지 않았다.
//  무엇을: Windows 가 맨 이름을 푸는 규칙(PATH 폴더 순서 × PATHEXT 순서 — 확장자 없는 파일은 후보가 아니다)대로
//   실제 파일을 찾고,
//   · `.exe`/`.com` → 그 절대 경로.
//   · npm cmd-shim(`.cmd`) → 셰임이 가리키는 진짜 대상으로 내려간다. 대상이 `.exe` 면 그 경로(claude-code 2.x 는
//     `bin/claude.exe`), node 스크립트면 `node.exe <스크립트>`(옛 claude-code · codex 류).
//   · 그 밖(셰임 모양이 낯선 `.cmd`/`.bat`, 못 찾음) → **입력 그대로** 돌려준다(종전 동작 — 무회귀).
//  ⚠ `cmd.exe /c` 로 감싸는 폴백은 일부러 안 한다: psmux → CreateProcessW → cmd.exe 로 가는 동안 `--settings`
//   JSON 의 따옴표와 cmd 특수문자(& | ^ %)가 다시 해석된다(#3626 — psmux 의 따옴표 운반 결함과 같은 경계). 검증 안 된
//   래퍼를 끼우는 것보다 종전대로 두는 편이 낫다(catalog.harnessLaunchArgv 머리말과 같은 판단).
//  ⚠ 인자(argv[1..])는 손대지 않는다 — 첫 칸만 바뀐다. 사람 텍스트가 이 경로로 들어오지 않는다.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface WinLaunchFs {
  /** 일반 파일이 있나(폴더는 false). */
  isFile(p: string): boolean;
  /** 텍스트로 읽기 — 못 읽으면 null. */
  readText(p: string): string | null;
}

/** 이 컴퓨터의 파일(동기 — 세션 생성마다 PATH 폴더 몇 개를 stat 할 뿐이다). */
export const winLaunchFs: WinLaunchFs = {
  isFile: (p) => { try { return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false; } catch { return false; } },
  readText: (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } },
};

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const DIRECT_EXT = new Set([".exe", ".com"]);
const SHIM_EXT = new Set([".cmd", ".bat"]);

function envGet(env: Record<string, string | undefined>, key: string): string {
  // Windows 의 process.env 는 키 대소문자를 가리지 않지만 주입된 평범한 객체는 가린다(Path · PATH 둘 다 흔하다).
  const hit = Object.keys(env).find((k) => k.toUpperCase() === key);
  return hit ? String(env[hit] ?? "") : "";
}

/** (순수) Windows 의 맨 이름 해소 — PATH 폴더마다 PATHEXT 순서로. 확장자 없는 파일은 후보가 아니다. 못 찾으면 null. */
export function whichWin(name: string, env: Record<string, string | undefined>, fs: WinLaunchFs): string | null {
  const exts = (envGet(env, "PATHEXT") || DEFAULT_PATHEXT).split(";").map((e) => e.trim().toLowerCase()).filter((e) => e.startsWith("."));
  const own = path.win32.extname(name).toLowerCase();
  const names = own && exts.includes(own) ? [name] : exts.map((e) => name + e);
  for (const raw of envGet(env, "PATH").split(";")) {
    const dir = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    for (const n of names) {
      const p = path.win32.join(dir, n);
      if (fs.isFile(p)) return p;
    }
  }
  return null;
}

/**
 * (순수) npm cmd-shim 이 가리키는 진짜 실행 대상. 모르는 모양이면 null.
 *  cmd-shim 의 두 모양(npm/cmd-shim lib/index.js writeShim_):
 *   ① 셔뱅 없는 대상(.exe 등):  `"%dp0%\node_modules\…\claude.exe"   %*`
 *   ② 셔뱅 대상(node 스크립트): `SET "_prog=node"` … `"%_prog%"  "%dp0%\node_modules\…\cli.js" %*`
 */
export function npmShimTarget(shimPath: string, text: string, env: Record<string, string | undefined>, fs: WinLaunchFs): string[] | null {
  const dir = path.win32.dirname(shimPath);
  const line = text.split(/\r?\n/).reverse().find((l) => l.includes("%*"));
  if (!line) return null;
  const targets = [...line.matchAll(/"%dp0%\\([^"%]+)"/g)].map((m) => path.win32.join(dir, m[1]));
  if (!targets.length) return null;
  if (!line.includes("%_prog%")) {
    const t = targets[0];
    return DIRECT_EXT.has(path.win32.extname(t).toLowerCase()) && fs.isFile(t) ? [t] : null;
  }
  // ② — 인터프리터는 node 만 안다(셰임이 `node.exe` 를 옆에 두면 그것, 아니면 PATH 의 node.exe).
  const prog = /SET "_prog=([^"]+)"/i.exec(text.split(/\r?\n/).filter((l) => !/%dp0%/i.test(l)).join("\n"))?.[1];
  if (!prog || prog.toLowerCase() !== "node") return null;
  const script = targets[0];
  if (!fs.isFile(script)) return null;
  const sideNode = path.win32.join(dir, "node.exe");
  const node = fs.isFile(sideNode) ? sideNode : whichWin("node.exe", env, fs);
  return node ? [node, script] : null;
}

/** (순수) pane argv 의 첫 칸을 바로 띄울 수 있는 절대 경로로. 못 풀면 입력 그대로. */
export function resolveWinLaunchArgv(argv: readonly string[], env: Record<string, string | undefined>, fs: WinLaunchFs): string[] {
  const head = argv[0];
  if (!head || /[\\/:]/.test(head)) return [...argv];   // 이미 경로다 — 사람이·코드가 정한 그대로 둔다
  const found = whichWin(head, env, fs);
  if (!found) return [...argv];
  const ext = path.win32.extname(found).toLowerCase();
  if (DIRECT_EXT.has(ext)) return [found, ...argv.slice(1)];
  if (SHIM_EXT.has(ext)) {
    const text = fs.readText(found);
    const real = text == null ? null : npmShimTarget(found, text, env, fs);
    if (real) return [...real, ...argv.slice(1)];
  }
  return [...argv];
}
