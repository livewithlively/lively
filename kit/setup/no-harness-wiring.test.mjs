#!/usr/bin/env node
// 하네스 없이 설치(#6173) — 고를 AI 가 없을 때 설치기가 **Claude Code 에 연결하지 않는다**를 실제 설치기를 돌려 고정한다.
//  사고(2026-12-13 윈도우 · 관리형 · 데스크톱 앱): Codex 만 연결했는데 설정 «내 컴퓨터» 가 «Claude Code 연결됨» 이었다.
//   새 PC 에서 앱이 명령어를 깐 뒤 빠진 키트 파일을 `lively update` 로 채우는데(desktop computer-bridge.repairSetupKit), 그때는
//   아직 AI 도구가 하나도 없다 → CLI syncKit 이 «하네스 없이 진행» 하며 `--harness claude` 로 설치기를 불렀다 → ~/.claude/settings.json 에
//   라이블리 훅이 박혔다 → `lively status` 의 harness.claude.wired(그 파일에 .lively/hooks/ 가 있나)가 참 → 앱 · 화면이 «연결됨».
//  그래서 설치기는 `--no-harness` 를 받으면 공용 파일(~/.lively)만 깔고 어떤 AI 의 설정도 만들지 않는다.
//  엣지 표:
//   N1 --no-harness → ~/.claude/settings.json 을 만들지 않는다(그 파일의 라이블리 훅 = status 의 «Claude 연결됨»)
//   N2 --no-harness → ~/.claude 의 명령 파일(lively-mode 등)도 만들지 않는다
//   N3 --no-harness → 공용 파일(~/.lively/hooks)은 깐다(나중에 AI 를 깔고 [연결] 하면 바로 쓴다)
//   N4 --no-harness 가 이미 있는 사람의 ~/.claude/settings.json 을 건드리지 않는다(바이트 동일)
//   N5 대조 — --harness 를 안 주면 종전대로 claude(손으로 돌리는 설치기 · 구 CLI 의 호출은 그대로)
//   ⓪ 실 홈 무접촉
//  실행: node kit/setup/no-harness-wiring.test.mjs
import { mkdtempSync, rmSync, mkdirSync, cpSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SANDBOX = mkdtempSync(join(tmpdir(), "no-harness-wiring-test-"));
const BUNDLE = join(SANDBOX, "bundle");
const HOME = join(SANDBOX, "home");
const SETTINGS = join(HOME, ".claude", "settings.json");

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };
const check = (name, cond, why) => (cond ? ok(name) : bad(name, why));
const digest = (p) => { try { return createHash("sha256").update(readFileSync(p)).digest("hex") + ":" + statSync(p).mode; } catch { return "(none)"; } };

const REAL_SETTINGS = join(homedir(), ".claude", "settings.json");
const REAL_BEFORE = digest(REAL_SETTINGS);

const { HOOK_SCRIPTS: HOOKS } = await import(pathToFileURL(join(KIT, "setup", "user-install.mjs")).href);
const { SETUP_FILES } = await import(pathToFileURL(join(KIT, "setup", "kit-manifest.mjs")).href);
function makeBundle() {
  rmSync(BUNDLE, { recursive: true, force: true });
  mkdirSync(join(BUNDLE, ".claude", "hooks"), { recursive: true });
  mkdirSync(join(BUNDLE, ".lively"), { recursive: true });
  mkdirSync(join(BUNDLE, "setup"), { recursive: true });
  for (const h of HOOKS) cpSync(join(KIT, "hooks", h), join(BUNDLE, ".claude", "hooks", h));
  for (const f of SETUP_FILES) cpSync(join(KIT, "setup", f), join(BUNDLE, "setup", f));
  writeFileSync(join(BUNDLE, ".lively-org-name"), "테스트조직\n");
  writeFileSync(join(BUNDLE, ".lively", "auto-approve.json"), JSON.stringify({ allow: ["mcp__lively__whoami"] }));
  writeFileSync(join(BUNDLE, ".lively", "mcp-servers.json"), JSON.stringify({ servers: [] }));
}
function freshHome() {
  rmSync(HOME, { recursive: true, force: true });
  mkdirSync(join(HOME, ".lively"), { recursive: true });
  writeFileSync(join(HOME, ".lively", "gateway-url"), "http://localhost:8080\n");   // 토큰 없음 = 네트워크 미접촉
}
function runInstall(harnessArgs) {
  const r = spawnSync(process.execPath, [join(BUNDLE, "setup", "user-install.mjs"), ...harnessArgs, "--clone-root", BUNDLE],
    { env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOME: HOME }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`설치기 exit=${r.status}\n${r.stderr || r.stdout}`);
}
const hasKitHooks = () => {
  const s = existsSync(SETTINGS) ? readFileSync(SETTINGS, "utf8") : "";
  return s.includes(".lively/hooks/") || s.includes(".lively\\\\hooks\\\\");
};

try {
  makeBundle();

  // N1 · N2 · N3 — AI 가 하나도 없는 새 PC
  {
    freshHome();
    runInstall(["--no-harness"]);
    check("N1 --no-harness → ~/.claude/settings.json 없음(Claude 에 연결하지 않는다)", !existsSync(SETTINGS),
      `settings.json 이 생겼다(라이블리 훅 ${hasKitHooks() ? "있음" : "없음"})`);
    check("N2 --no-harness → ~/.claude/commands 없음", !existsSync(join(HOME, ".claude", "commands")), "Claude 명령 파일을 깔았다");
    check("N3 --no-harness → 공용 훅(~/.lively/hooks)은 깐다", existsSync(join(HOME, ".lively", "hooks", HOOKS[0])), "공용 파일이 빠졌다");
  }

  // N4 — 사람이 쓰던 settings.json 은 그대로
  {
    freshHome();
    mkdirSync(dirname(SETTINGS), { recursive: true });
    writeFileSync(SETTINGS, JSON.stringify({ theme: "dark" }, null, 2) + "\n");
    const before = digest(SETTINGS);
    runInstall(["--no-harness"]);
    check("N4 --no-harness → 기존 settings.json 바이트 동일", digest(SETTINGS) === before, "사람의 설정 파일을 고쳤다");
  }

  // N5 — 대조(관측 장치가 살아 있다는 배선 단언이기도 하다): --harness 를 안 주면 종전대로 claude 배선
  {
    freshHome();
    runInstall([]);
    check("N5 --harness 없음 → 종전대로 claude 배선", hasKitHooks(), "기본값이 바뀌었다(또는 관측이 죽었다)");
  }
} catch (e) {
  bad("실행", e?.message || String(e));
}

check("⓪ 실 ~/.claude/settings.json 무접촉(지문 동일)", digest(REAL_SETTINGS) === REAL_BEFORE, "실 홈이 변경됐다");
rmSync(SANDBOX, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
