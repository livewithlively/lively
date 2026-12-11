#!/usr/bin/env node
// 사람 세션 안의 «안쪽 실행» 판정(kit/hooks/nested-run.mjs, #6123) — 값으로 잰다.
//  사양(엣지 표 — 행 하나가 시나리오 하나):
//   N1  사람 세션 박스의 본 Claude(대화형 cli · attended 1)                          → 안쪽 아님
//   N2  ★사람 세션 박스 안의 `claude -p`(sdk-cli)                                      → 안쪽
//   N3  SESSION_ATTENDED=0(진입점 표시 없이)                                            → 안쪽
//   N4  ★사람 세션 박스 안의 `codex exec`(대화 파일 머리 originator codex_exec · 실사고)  → 안쪽
//   N5  본 Codex TUI(originator codex-tui · source cli)                                → 안쪽 아님
//   N6  Codex 대화 파일이 없거나 못 읽거나 session_meta 가 아님                          → 안쪽 아님(registry.headless 와 반대 — 본 AI 의 보고를 끊지 않는다)
//   N7  박스가 아님(LIVELY_SESSION_ID 없음 · 꼴이 아님)                                  → 안쪽 아님
//   N8  사람 세션이 아님(task · managed · app — 본 AI 자체가 비대화로 돈다) · 종류 없음    → 안쪽 아님
//   N9  판별 수단이 없는 하네스(cursor · grok …)                                         → 안쪽 아님
//   O1  조직 훅 env: 안쪽이면 LIVELY_SESSION_KIND=nested · LIVELY_RUN_NESTED=1 · 나머지 그대로 / 아니면 같은 객체
//   W1  조직 훅의 «사람의 작업 세션» 판정이 kind=human 만 참이다(그래서 nested 면 이름 짓기 · 첫 지시 프로젝트가 비켜선다)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { nestedRun, positivelyHeadless, orgHookEnv } from "./nested-run.mjs";

let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL ${name}${detail !== undefined ? " — " + JSON.stringify(detail) : ""}`);
};

const BOX = { LIVELY_SESSION_ID: "box-sangmin-yoon-370e8bc3", LIVELY_SESSION_KIND: "human" };
const claude = (extra) => ({ ...BOX, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1", ...extra });
const meta = (o) => JSON.stringify({ timestamp: "2026-12-11T10:51:06Z", type: "session_meta", payload: { id: "01a264ba-63a2-7ff2-b313-fc4382f80365", ...o } }) + "\n";
const CODEX_PATH = "/Users/lively/.codex/sessions/2026/12/11/rollout-2026-12-11T19-51-06-01a264ba-63a2-7ff2-b313-fc4382f80365.jsonl";
const codexRun = (head, env = BOX) => nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env, readHead: () => head });

ok(nestedRun({ harnessId: "claude", env: claude() }) === false, "N1 본 Claude(대화형) → 안쪽 아님");
ok(nestedRun({ harnessId: "claude", env: claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" }) }) === true, "N2 ★`claude -p`(sdk-cli) → 안쪽");
ok(nestedRun({ harnessId: "claude", env: claude({ CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_CODE_SESSION_ATTENDED: "0" }) }) === true, "N3 attended=0 → 안쪽");
ok(codexRun(meta({ originator: "codex_exec", source: "exec" })) === true, "N4 ★`codex exec`(실사고) → 안쪽");
ok(codexRun(meta({ originator: "codex-tui", source: "cli" })) === false, "N5 본 Codex TUI → 안쪽 아님");
ok(codexRun("") === false && nestedRun({ harnessId: "codex", payload: {}, env: BOX, readHead: () => meta({ originator: "codex_exec" }) }) === false
  && nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env: BOX, readHead: () => { throw new Error("ENOENT"); } }) === false
  && codexRun('{"type":"response_item"}') === false,
  "N6 Codex 대화 파일 없음 · 못 읽음 · session_meta 아님 → 안쪽 아님");
ok(nestedRun({ harnessId: "claude", env: { ...claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), LIVELY_SESSION_ID: "" } }) === false
  && nestedRun({ harnessId: "claude", env: { ...claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), LIVELY_SESSION_ID: "claude-abc" } }) === false,
  "N7 박스가 아님 → 안쪽 아님");
ok(["task", "managed", "app", ""].every((k) => nestedRun({ harnessId: "claude", env: { ...claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), LIVELY_SESSION_KIND: k } }) === false),
  "N8 사람 세션이 아님 · 종류 없음 → 안쪽 아님");
ok(["cursor", "grok", "antigravity", "opencode", ""].every((h) => nestedRun({ harnessId: h, env: claude({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }) }) === false)
  && positivelyHeadless("cursor", {}, {}, () => "") === false,
  "N9 판별 수단이 없는 하네스 → 안쪽 아님");

const base = { ...BOX, LIVELY_TOKEN: "t", PATH: "/usr/bin" };
const o = orgHookEnv(base, true);
ok(o.LIVELY_SESSION_KIND === "nested" && o.LIVELY_RUN_NESTED === "1" && o.LIVELY_SESSION_ID === BOX.LIVELY_SESSION_ID && o.LIVELY_TOKEN === "t" && base.LIVELY_SESSION_KIND === "human"
  && orgHookEnv(base, false) === base, "O1 조직 훅 env — 안쪽이면 kind=nested(원본 env 는 그대로) · 아니면 같은 객체", o);

//  W1 — 조직 훅이 «사람의 작업 세션» 을 kind=human 으로만 가른다(nested 면 비켜선다). 기본 조직 훅(서버가 나르는 사본)과 예제 원본 둘 다.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const humanOnly = /if \(kind\) return kind === \\?"human\\?";/;
const files = ["kit/hooks/examples/session-name-ask.org-hook.mjs", "kit/hooks/examples/project-auto-bind.org-hook.mjs", "src/org/delivery/default-content.ts"];
const miss = files.filter((f) => !humanOnly.test(readFileSync(join(root, f), "utf8")));
ok(miss.length === 0, "W1 이름 짓기 · 첫 지시 프로젝트 훅은 kind=human 만 «사람의 작업 세션» 이다", miss);

console.log(`\nnested-run tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
