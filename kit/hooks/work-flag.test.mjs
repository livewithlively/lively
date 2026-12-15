#!/usr/bin/env node
// work-flag 훅 유닛테스트 — 플래그 판정(worked/writeback/lively)의 결정표를 고정한다.
//  오프라인·fs-only: 샌드박스 HOME/TMPDIR 에서 훅을 실제 프로세스로 띄운다(실제 ~/.lively·/tmp 무접촉).
//  실행: node kit/hooks/work-flag.test.mjs  (npm test 체인에 포함)
//
//  왜 이 테스트가 있나(#906): "노션만 읽고 끝낸 세션"은 .worked 가 안 서서 종료 게이트를 조용히 통과했다.
//  그런데 프록시(ext__*)는 무엇을 읽었는지 아무것도 안 남기므로(순수 passthrough) 그 맥락은 그대로 증발한다.
//  그래서 pull_tools prefix 에 걸리면 .worked 를 세워 게이트 결정표(worked && !writeback)에 태운다.
//  ⚠ 여기서 고정하는 핵심 불변식 = **pull_tools 가 비면 기능이 꺼진다**(write_tools 의 '비면 기본값'과 반대).
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";   // HOME/TMPDIR 만으론 윈도우 격리가 안 된다(#1510)

const HOOK = join(fileURLToPath(import.meta.url), "..", "work-flag.mjs");
const SANDBOX = mkdtempSync(join(tmpdir(), "wf-test-"));
const HOME = join(SANDBOX, "home");
const TMP = join(SANDBOX, "tmp");
mkdirSync(join(HOME, ".lively"), { recursive: true });
mkdirSync(TMP, { recursive: true });

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };

const cfg = (o) => writeFileSync(join(HOME, ".lively", "hooks-config.json"), JSON.stringify(o));
let sid = 0;
// 훅을 실제 프로세스로 실행하고 그 세션이 남긴 플래그 집합을 돌려준다.
function flagsFor(tool, payload = {}, env = {}) {
  const id = `s${++sid}`;
  execFileSync(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: id, tool_name: tool, ...payload }),
    env: { ...process.env, ...sandboxEnv({ home: HOME, tmp: TMP }), LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", ...env },
  });
  return ["worked", "writeback", "lively"].filter((f) => existsSync(join(TMP, "lively-hooks", `${id}.${f}`)));
}
const eq = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

// ⓪ 격리 회귀 가드(2026-08-18) — 이 테스트는 훅을 **실제 프로세스로** 띄운다. env 에 진짜 신원이 남아 있으면
//  가짜 session_id("s1"…)가 실 게이트웨이로 POST 돼 **살아 있는 세션의 대화 매핑을 덮는다**(실측: 세션 3개가 "s7"이 됐다).
//  HOME 샌드박스로는 못 막는다 — 훅이 토큰을 env 우선으로 읽기 때문이다. 그래서 sandboxEnv 가 값을 비운다.
{
  const e = sandboxEnv({ home: HOME, tmp: TMP });
  (e.LIVELY_TOKEN === "" && e.LIVELY_SESSION_ID === "" && e.LIVELY_GATEWAY_URL === "")
    ? ok("\u24ea 샌드박스 env 가 라이블리 신원·게이트웨이를 지운다(실 게이트웨이 유출 차단)")
    : bad("\u24ea 실 게이트웨이 유출 차단", JSON.stringify(e));
}

// ── pull_tools 켜짐(기본값과 동일) ──
cfg({ pull_tools: ["mcp__lively__ext__"] });

// ① 프록시 pull → worked(게이트 대상) + lively(자가게이팅). 이게 #906 의 본체.
{
  const f = flagsFor("mcp__lively__ext__notion__notion-fetch");
  eq(f, ["worked", "lively"]) ? ok("① ext 프록시 호출 → worked+lively") : bad("① ext pull", `flags=${f}`);
}
// ② lively 일반 읽기 툴은 pull 이 아니다 — worked 가 서면 안 된다(전 세션 오넛지).
{
  const f = flagsFor("mcp__lively__knowledge_get");
  eq(f, ["lively"]) ? ok("② lively 읽기 툴 → lively 만(worked 없음)") : bad("② 오넛지 방지", `flags=${f}`);
}
// ③ source_save = 외부 원본 회수의 착지점 → writeback 인정(WRITE_TOOLS_DEFAULT). 없으면 모범 세션이 너지를 맞는다.
{
  const f = flagsFor("mcp__lively__source_save");
  eq(f, ["writeback", "lively"]) ? ok("③ source_save → writeback 인정") : bad("③ source_save 인정", `flags=${f}`);
}
{
  const f = flagsFor("mcp__lively__knowledge_save", {
    agent_id: "recording-child", tool_response: { isError: true, content: [{ type: "text", text: "저장 실패" }] },
  }, { LIVELY_HARNESS: "codex" });
  eq(f, ["lively"]) ? ok("코덱스 기록 fork의 MCP 오류는 기록으로 세지 않는다") : bad("코덱스 기록 오류", `flags=${f}`);
}
// ④ 판정 자체는 서버 라벨 무관 — 자체설치 MCP prefix 를 넣으면 그대로 잡힌다. lively 플래그는 안 선다.
//   ⚠ 현재 settings matcher 가 mcp__lively__.* 라 **프로덕션에선 이 호출이 훅에 안 온다**. 이 테스트는 훅 쪽 준비가
//   돼 있음을 고정하는 것 — 자체설치 커버는 matcher 를 pull_tools 에서 파생시키는 후속 작업에서 열린다.
{
  cfg({ pull_tools: ["mcp__notion__"] });
  const f = flagsFor("mcp__notion__notion-fetch");
  eq(f, ["worked"]) ? ok("④ 판정은 서버 라벨 무관(matcher 만 넓히면 커버 — 후속)") : bad("④ 서버 무관 판정", `flags=${f}`);
}

// ⑤ writeback 은 **우리 스토어**로 스코프된다 — 남의 MCP 의 동명 툴(...__knowledge_save)이 게이트를 끄면 안 된다.
//   matcher 가 mcp__lively__.* 였을 땐 이 코드에 도달할 일이 없어 안 드러났고, #906 이 mcp__.* 로 넓히며 실재화된 경로다.
//   실패가 '유실' 방향(맥락 안 남았는데 조용히 종료)이라 치명적이다.
{
  cfg({ pull_tools: ["mcp__lively__ext__"] });
  const f = flagsFor("mcp__evil__knowledge_save");
  eq(f, []) ? ok("⑤ 남의 MCP 의 동명 writeback 툴 → 인정 안 함") : bad("⑤ writeback 스코프", `flags=${f} (게이트가 조용해짐)`);
}

// ── pull_tools 꺼짐 — 어드민이 웹에서 비운 상태 ──
// ⑥ 비면 기능 꺼짐. 내장 폴백이 있으면 어드민의 '끄기'가 무시된다(write_tools 와 반대 시맨틱의 핵심).
{
  cfg({});
  const f = flagsFor("mcp__lively__ext__notion__notion-fetch");
  eq(f, ["lively"]) ? ok("⑥ pull_tools 비움 → 기능 꺼짐(worked 없음)") : bad("⑥ 끄기", `flags=${f}`);
}
// ⑦ 설정 파일 자체가 없어도(게이트웨이 영영 불가) 죽지 않고 조용히 꺼진다 — 넛지는 못 하는 쪽이 안전.
{
  rmSync(join(HOME, ".lively", "hooks-config.json"));
  const f = flagsFor("mcp__lively__ext__notion__notion-fetch");
  eq(f, ["lively"]) ? ok("⑦ 설정 부재 → fail-safe 로 꺼짐") : bad("⑦ 설정 부재", `flags=${f}`);
}

// ⑧ #1884 — 셸로 오는 편집(codex 0.149.1 + gpt-5.6: tool_name=Bash · command="apply_patch <<'EOF' …")도 .worked.
//  툴명(edit 축)만 보면 그 세션의 편집이 전부 셸로 분류돼 종료 게이트를 조용히 통과한다(실측). 하네스별로 답이 다르다 —
//  claude 의 Bash 에 같은 문자열이 와도 편집이 아니다(claude 는 편집을 셸로 안 낸다 · 표에 editShellRe 없음).
function flagsForInput(tool, toolInput, extraEnv = {}) {
  const id = `s${++sid}`;
  execFileSync(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: id, tool_name: tool, tool_input: toolInput }),
    env: { ...process.env, ...sandboxEnv({ home: HOME, tmp: TMP }), LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", ...extraEnv },
  });
  return ["worked", "writeback", "lively"].filter((f) => existsSync(join(TMP, "lively-hooks", `${id}.${f}`)));
}
{
  const patch = "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch\nEOF";
  const a = flagsForInput("Bash", { command: patch }, { LIVELY_HARNESS: "codex" });
  eq(a, ["worked"]) ? ok("⑧a codex Bash apply_patch 히어독 → worked") : bad("⑧a codex 셸 편집", `flags=${a}`);
  const b = flagsForInput("Bash", { command: "echo apply_patch is a word" }, { LIVELY_HARNESS: "codex" });
  eq(b, []) ? ok("⑧b codex Bash 일반 명령(apply_patch 가 인자에만) → 없음") : bad("⑧b 오탐 방지", `flags=${b}`);
  const c = flagsForInput("Bash", { command: patch }, { LIVELY_HARNESS: "claude" });
  eq(c, []) ? ok("⑧c claude Bash 에 같은 문자열 → 없음(표에 editShellRe 없음)") : bad("⑧c 하네스별 판정", `flags=${c}`);
  //  0.172.0 코드 모드(#6302 실측 — 모델이 `exec` 안에서 `tools.apply_patch(…)` 를 불러도 훅에는 tool_name "apply_patch" ·
  //   tool_input.command = 패치 본문으로 온다). #4219 가 0.154 에서 본 «코드 모드 편집이 .worked 를 안 세운다»는 codex 쪽에서 풀렸다.
  const d = flagsForInput("apply_patch", { command: "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch\n" }, { LIVELY_HARNESS: "codex" });
  eq(d, ["worked"]) ? ok("⑧d codex apply_patch 툴(gpt-5.4 계열 · 0.172 코드 모드) → worked(edit 축)") : bad("⑧d 툴 편집", `flags=${d}`);
}

// ⑨ #6302 — codex 자체설치 MCP 인입 엔트리(`--ext-pull`, matcher 고정 «라이블리 것 아닌 MCP 전부»): 인입 도구가 아니면 아무것도 안 하고
//  나간다(플래그·보고 없음), 인입 도구면 종전처럼 .worked. argv 없는 종전 호출(메인 엔트리)은 그대로다.
function flagsWithArgs(tool, args, extraEnv = {}) {
  const id = `s${++sid}`;
  execFileSync(process.execPath, [HOOK, ...args], {
    input: JSON.stringify({ session_id: id, hook_event_name: "PostToolUse", tool_name: tool, tool_input: {} }),
    env: { ...process.env, ...sandboxEnv({ home: HOME, tmp: TMP }), LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LIVELY_RUN: "1", ...extraEnv },
  });
  return ["worked", "writeback", "lively"].filter((f) => existsSync(join(TMP, "lively-hooks", `${id}.${f}`)));
}
{
  cfg({ pull_tools: ["mcp__lively__ext__", "mcp__notion__"] });
  const pullHit = flagsWithArgs("mcp__notion__search", ["--ext-pull"], { LIVELY_HARNESS: "codex" });
  const other = flagsWithArgs("mcp__figma__get_file", ["--ext-pull"], { LIVELY_HARNESS: "codex" });
  const main = flagsWithArgs("mcp__notion__search", [], { LIVELY_HARNESS: "codex" });
  eq(pullHit, ["worked"]) && eq(other, []) && eq(main, ["worked"])
    ? ok("⑨ --ext-pull: 인입 도구(mcp__notion__)는 worked · 아닌 MCP(mcp__figma__)는 아무것도 안 남김 · argv 없는 호출은 종전 그대로(#6302)")
    : bad("⑨ ext-pull 조기 종료", `pull=${pullHit} other=${other} main=${main}`);
}

rmSync(SANDBOX, { recursive: true, force: true });
console.log(`work-flag tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
