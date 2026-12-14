// 노드가 «이 PC 에 지금 깔린 AI» 를 다시 아는 자리 (#6218, 2026-12-14) — 순수 함수 모음. 배선은 agent.ts.
//
// ── 왜 ──────────────────────────────────────────────────────────────────────────
//  노드는 게이트웨이에 붙을 때 한 번(hello) 띄울 수 있는 AI 를 재서 알렸다(#1713). 그런데 앱의 처음 설정은 순서가 반대다:
//   ① 워크스페이스에 들어오자마자 AI 없이 «이 PC 설정»(명령어 · 작업 폴더 · 노드)을 한다(desktop auto-tool firstRunRows).
//   ② 그 뒤 «AI 연결» 에서 claude · codex 를 깐다(desktop computerAiLogin — 명령어가 이미 있으면 도구만 깔고 노드는 그대로 둔다).
//  그래서 노드는 «셸만» 이라고 알린 채 남았고, 홈은 그 컴퓨터를 «AI를 못 찾음» 으로 잠근 뒤 «자동» 을 중앙 컴퓨터로 풀었다
//  (원준 2026-12-14 — 윈도우 PC 를 초기화 스크립트로 지우고 처음부터 설치 · 온보딩에서 Codex · Claude 연결).
//
//  윈도우는 한 겹 더 있다 — 에이전트 프로세스의 PATH 는 **뜰 때의 스냅샷**이다. 설치기가 사용자 PATH(레지스트리)에 넣은
//   `~/.local/bin`(claude) · `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`(codex) 을 이미 돌고 있는 프로세스는 모른다.
//   node-agent.env 의 PATH 줄로는 못 고친다 — 런처가 `node --env-file` 로 읽는데 Node 는 **이미 있는 변수를 그 파일로 덮지 않는다**
//   (실측 2026-12-14, Node v22: PATH=… 를 적은 파일을 줘도 process.env.PATH 는 그대로, 없던 변수만 들어왔다).
//
// ── 무엇을 하나 ─────────────────────────────────────────────────────────────────
//  · freshPath      — PATH 를 다시 만든다. 윈도우는 레지스트리(머신 → 사용자) PATH 를 지금 PATH 앞에 합치고, 모든 OS 에서
//                     공급사 설치 자리(vendorBinDirs)가 있으면 맨 뒤에 붙인다(사람이 정한 순서를 앞지르지 않는다).
//  · presentBins    — 실행 파일이 PATH · 설치 자리에 **있는지만** 본다(파일 확인 — 프로세스를 띄우지 않아 15초마다 돌려도 싸다).
//  · mergeReported  — 알린 목록에 새로 찾은 것을 **더하기만** 한다. 한 번 잰 `--version` 이 잠깐 실패했다고(자동 업데이트 중 ·
//                     백신 검사) 잘 되던 컴퓨터를 «AI를 못 찾음» 으로 잠그지 않는다. 지운 AI 는 종전처럼 다음 연결(hello) 때 빠진다.
//
// ⚠ 순수 모듈이다 — 파일 확인 · env · 플랫폼을 주입받는다(harness-path.test.ts 가 윈도우 경우까지 맥·리눅스에서 표로 시험한다).
//  노드 에이전트 번들에 실린다(scripts/node-agent-allowed-modules.json) — node 내장 말고는 import 하지 않는다.
import path from "node:path";

type Env = Record<string, string | undefined>;

const pathApi = (platform: string): typeof path.posix => (platform === "win32" ? path.win32 : path.posix);
const sepOf = (platform: string): string => (platform === "win32" ? ";" : ":");

/** env 에서 이름으로 값을 찾는다 — 윈도우는 대소문자를 가리지 않는다(`Path` · `LocalAppData`). */
export function envGet(env: Env, name: string, platform: string): string | undefined {
  if (platform !== "win32") return env[name];
  if (env[name] !== undefined) return env[name];
  const k = Object.keys(env).find((x) => x.toUpperCase() === name.toUpperCase());
  return k === undefined ? undefined : env[k];
}

/**
 * env 의 PATH 를 바꾼다. 윈도우의 env **사본**(`{ ...process.env }`)은 키가 `Path` 라서 `PATH` 를 새로 만들면 둘이 겹친다 —
 *  그 키를 찾아 쓰고 다른 꼴은 지운다(kit cmd-node envWithPath 와 같은 규칙). POSIX 는 대소문자가 다른 변수라 `PATH` 만 만진다.
 */
export function setEnvPath(env: Env, value: string, platform: string): void {
  if (platform !== "win32") { env.PATH = value; return; }
  const keys = Object.keys(env).filter((k) => k.toUpperCase() === "PATH");
  const keep = keys[0] ?? "PATH";
  for (const k of keys) if (k !== keep) delete env[k];
  env[keep] = value;
}

/**
 * 공급사 설치기가 AI 실행 파일을 두는 자리 — kit/hooks/harness-registry.mjs 의 install.{posix,win}.binDir 와 같은 자리다
 *  (harness-path.test.ts 가 그 표와 대조한다). 윈도우 opencode 는 npm 전역이라 표에 자리가 없어 npm 기본 자리(%APPDATA%\npm)를 본다
 *  — desktop/main/harness-detect.mjs 의 extraBinDirs 와 같은 목록이다.
 */
export function vendorBinDirs(home: string, env: Env, platform: string): string[] {
  const p = pathApi(platform);
  const dirs = [p.join(home, ".local", "bin"), p.join(home, ".opencode", "bin"), p.join(home, ".grok", "bin")];
  if (platform === "win32") {
    const local = envGet(env, "LOCALAPPDATA", platform) || p.join(home, "AppData", "Local");
    const roaming = envGet(env, "APPDATA", platform) || p.join(home, "AppData", "Roaming");
    dirs.push(
      p.join(local, "Programs", "OpenAI", "Codex", "bin"),
      p.join(local, "agy", "bin"),
      p.join(local, "cursor-agent"),
      p.join(roaming, "npm"),
    );
  }
  return dirs;
}

/** 윈도우 PATH 항목의 같음 — 대소문자 · 끝의 빗금 · 빗금 방향을 무시한다(host-effects normalizeWindowsPathEntry 와 같은 자). */
const winKey = (e: string): string => e.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
const posixKey = (e: string): string => e.replace(/\/+$/, "") || "/";

/**
 * (순수) PATH 조각들을 순서대로 합친다 — 빈 항목 · 중복을 뺀다(앞에 나온 것이 이긴다).
 *  깨진 글자(U+FFFD)가 든 항목도 뺀다: 한국어 윈도우의 `reg.exe` 는 콘솔 코드페이지(cp949)로 답해, 못 푼 한글 경로는
 *  어디에도 없는 폴더가 될 뿐이다(그 자리의 실행 파일은 설치 자리 목록이 따로 잡는다).
 */
export function mergePathEntries(chunks: ReadonlyArray<string | null | undefined>, platform: string): string {
  const sep = sepOf(platform);
  const key = platform === "win32" ? winKey : posixKey;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    for (const raw of String(chunk ?? "").split(sep)) {
      const e = platform === "win32" ? raw.trim() : raw;
      if (!e || e.includes("�")) continue;
      const k = key(e);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(e);
    }
  }
  return out.join(sep);
}

/**
 * (순수) 다시 만든 PATH.
 *  · 윈도우: 머신 → 사용자(레지스트리) → 지금 → 설치 자리. 윈도우가 새 프로세스에 주는 순서(머신 → 사용자)를 따르고,
 *    지금 PATH 는 뒤에 두되 버리지 않는다(런처가 일부러 넣은 항목이 있을 수 있다 — kit mergeWindowsRegistryPath 와 같은 순서).
 *    레지스트리를 못 읽었으면(둘 다 null) 지금 PATH 에 설치 자리만 붙는다.
 *  · 그 밖: 지금 → 설치 자리.
 *  설치 자리는 **있는 폴더만** 붙인다(없는 폴더로 PATH 를 늘리지 않는다).
 */
export function freshPath(o: {
  current: string; machine?: string | null; user?: string | null;
  vendor: readonly string[]; exists: (p: string) => boolean; platform: string;
}): string {
  const vendor = o.vendor.filter((d) => { try { return o.exists(d); } catch { return false; } });
  const tail = vendor.join(sepOf(o.platform));
  const chunks = o.platform === "win32" ? [o.machine, o.user, o.current, tail] : [o.current, tail];
  return mergePathEntries(chunks, o.platform);
}

/** (순수) `reg.exe query <hive> /v Path` 출력에서 값 — 이름 · 형식 뒤 전부(값에 빈칸이 흔하다). 못 찾으면 null. */
export function regPathValue(out: string): string | null {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/mi.exec(String(out || ""));
  return m ? m[1].trim() : null;
}

/** (순수) `%USERPROFILE%` 같은 확장 토큰을 env 로 편다 — 안 펴면 그 항목이 통째로 죽는다. 모르는 이름은 그대로 둔다. */
export function expandWinVars(value: string, env: Env): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => envGet(env, name, "win32") ?? whole);
}

/**
 * (순수) 콘솔 출력 바이트를 글로 — UTF-8 로 먼저 풀고, 깨지면 한국어 윈도우의 코드페이지(cp949 — WHATWG «euc-kr» 디코더가 곧 그것)로.
 *  둘 다 깨지면 UTF-8 판을 그대로 준다 — 깨진 항목은 mergePathEntries 가 거르고, 영문 항목은 살린다.
 */
export function decodeConsole(raw: Uint8Array | string): string {
  if (typeof raw === "string") return raw;
  const utf8 = Buffer.from(raw).toString("utf8");
  if (!utf8.includes("�")) return utf8;
  try {
    const t = new TextDecoder("euc-kr").decode(raw);
    if (!t.includes("�")) return t;
  } catch { /* ICU 가 없는 빌드 */ }
  return utf8;
}

/** 실행 파일로 치는 확장자 — 윈도우는 cmd 가 이름만으로 실행하는 것(PATHEXT 기본)만 센다. `.ps1` · 확장자 없는 sh 셰임은 cmd 가 못 띄운다. */
const binExts = (platform: string): string[] => (platform === "win32" ? [".exe", ".cmd", ".bat", ".com"] : [""]);

/**
 * (순수) 실행 파일이 dirs 중 어디에든 있는 하네스 키 — 파일 확인만 한다(띄워 보지 않는다).
 *  여기서 «있다» 는 다시 잴 까닭일 뿐 판정이 아니다 — 실제 판정은 `--version` 이 한다(tasks.detectHarnesses).
 */
export function presentBins(
  wanted: ReadonlyArray<{ key: string; bin: string }>, dirs: readonly string[],
  exists: (p: string) => boolean, platform: string,
): string[] {
  const p = pathApi(platform);
  const exts = binExts(platform);
  const out: string[] = [];
  for (const h of wanted) {
    if (!h.bin) continue;
    const hit = dirs.some((d) => d && exts.some((x) => { try { return exists(p.join(d, h.bin + x)); } catch { return false; } }));
    if (hit) out.push(h.key);
  }
  return out;
}

/** (순수) PATH 문자열 → 폴더 목록. */
export function pathDirs(value: string, platform: string): string[] {
  return String(value || "").split(sepOf(platform)).map((d) => (platform === "win32" ? d.trim() : d)).filter(Boolean);
}

/**
 * (순수) 알린 목록 + 새로 찾은 것 — **더하기만** 한다. 순서는 카탈로그 순서(order)를 따른다 — 같은 내용이면 같은 배열이라
 *  «바뀌었나» 를 글자로 비교할 수 있다. order 에 없는 키(옛 카탈로그)는 뒤에 그대로 둔다.
 */
export function mergeReported(reported: readonly string[], found: readonly string[], order: readonly string[]): string[] {
  const all = new Set([...reported, ...found]);
  const known = order.filter((k) => all.has(k));
  const rest = [...all].filter((k) => !order.includes(k));
  return [...known, ...rest];
}

/** (순수) 지금 다시 잴 까닭이 있나 — 아직 못 찾은 AI 중 실행 파일이 **새로** 보인 것이 있다(지난번에 없던 것). */
export function newlyPresent(now: readonly string[], before: readonly string[]): string[] {
  const was = new Set(before);
  return now.filter((k) => !was.has(k));
}
