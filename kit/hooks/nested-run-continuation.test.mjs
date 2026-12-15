#!/usr/bin/env node
// 사람이 보던 Claude 대화를 **백그라운드로 옮겨 이어 간** 작업은 박스의 본 AI 다 (kit/hooks/nested-run.mjs claudeContinuationOf, #6254) — 값으로 잰다.
//
//  신고(상민님 2026-12-15): 진짜 세션(box-sangmin-yoon-4a21fc7a)과 똑같은 내용이 사이드바에 «기록만 남은 세션» 으로 한 줄 더 섰다.
//   맥미니 실측: Claude Code 2.1.347 이 그 박스의 대화(145b8751)를 백그라운드 작업으로 옮기며 새 대화(4f2fcdfc)를 열었다 —
//   새 파일 머리에 derived-from [145b8751 compact · 145b8751 fork], 옛 파일 끝에 continued-in → 4f2fcdfc. 작업의 훅은 «사람이 안 보는 실행»
//   표식을 달고 돌아 #6123 판정이 그 작업을 안쪽 실행으로 보고 대화 id 보고를 막았다(.mapped.try 가 한 번도 안 생겼다).
//
//  사양(엣지 표 — 행 하나가 시나리오 하나. 파일은 실제 임시 파일이고 실제 읽기 함수로 읽는다):
//   A1  ★옮겨 이어 감(derived-from [P compact · P fork] + P 끝 continued-in → 나) · 사람이 안 보는 표식  → 안쪽 아님 · 옛 대화 = P
//   A2  derived-from 이 subprocess(셸이 띄운 `claude -p`) — P 끝에 continued-in 이 있어도                → 안쪽 · null
//   A3  derived-from fork 인데 P 끝에 continued-in 없음(복제 · `--fork-session` — 옛 대화가 살아 있다)     → 안쪽 · null
//   A4  derived-from 이 자기 자신(압축 · resume)                                                        → 안쪽 · null
//   A5  내 대화 파일이 없음(대화 없이 대기 중인 예비 작업 · 첫 훅)                                       → 안쪽 · null
//   A6  derived-from P 인데 P 파일이 없음                                                               → 안쪽 · null
//   A7  P 끝의 continued-in 이 다른 대화를 가리킴                                                        → 안쪽 · null
//   A8  payload 의 session_id 가 대화 파일 이름과 다름                                                    → null
//   A9  긍정 신호 없음(대화형 본 AI) — 이어짐 판정을 부르지도 않는다                                       → 안쪽 아님(종전)
//   A10 `claude -p`(sdk-cli) + subprocess                                                              → 안쪽(종전)
//   A11 박스 밖 · 사람 세션 아님 — 이어짐 판정을 부르지 않는다                                             → 안쪽 아님(종전)
//   A12 (새 헬퍼의 빈 입력) 잘린 derived-from 줄 · 빈 머리 · 빈 끝 · 대화 파일 경로 없음 · 판정이 던짐       → 던지지 않고 null · 안쪽(종전)
//   A13 (경계) derived-from 줄이 머리 4KB 밖 · 64KB 안(앞에 긴 도구 목록 줄) → 찾는다 / 64KB 밖 → 못 찾는다
//   A14 (경계) 옛 파일이 커도 끝 64KB 안의 continued-in 은 찾는다 / continued-in 뒤에 64KB 넘게 더 쌓였으면 못 찾는다
//   A15 derived-from 에 P(compact·fork) + Q(subprocess) · 같은 id 가 fork 와 subprocess 둘 다 → 후보는 P 만
//   A16 Codex 하네스 — Claude 예외를 적용하지 않는다(이어짐 판정이 무엇을 답해도 codex 판정 그대로)
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nestedRun, claudeContinuationOf, derivedParents, saysContinuedIn } from "./nested-run.mjs";

let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL ${name}${detail !== undefined ? " — " + JSON.stringify(detail) : ""}`);
};

const ROOT = mkdtempSync(join(tmpdir(), "nr-cont-"));
const PROJ = join(ROOT, ".claude", "projects", "-Users-lively-workspace-project-5999");
const reset = () => { rmSync(PROJ, { recursive: true, force: true }); mkdirSync(PROJ, { recursive: true }); };

const P = "145b8751-3d97-4d48-bc5f-bab1842bf895";   // 옛 대화(사람이 보던 박스의 대화)
const X = "4f2fcdfc-8800-4b2b-a7f9-5756ecdf4978";   // 옮겨 이어 간 대화(백그라운드 작업)
const Q = "c2063b7d-11aa-4bbb-8ccc-0123456789ab";   // 셸이 띄운 하위 실행의 부모
const OTHER = "3aab4c27-1e6c-4985-b46a-024901023e91";

const line = (o) => JSON.stringify(o) + "\n";
const cc = (id, via) => ({ type: "claude_code_session", id, via });
//  새 대화 파일 머리 — 2.1.347 실측 순서(ai-title · agent-name · mode · permission-mode · session-owner · atis-latch · tools-used · derived-from · …).
const headOf = (self, sessions, { toolsBytes = 300 } = {}) =>
  line({ type: "ai-title", aiTitle: "매니지드 기능 외부앱 연결 현황", sessionId: self })
  + line({ type: "agent-name", agentName: "매니지드 기능 외부앱 연결 현황", sessionId: self })
  + line({ type: "mode", mode: "normal", sessionId: self })
  + line({ type: "permission-mode", permissionMode: "auto", sessionId: self })
  + line({ type: "tools-used", tools: Array.from({ length: Math.ceil(toolsBytes / 32) }, (_, i) => `mcp__lively__tool_${String(i).padStart(6, "0")}_x`), sessionId: self })
  + (sessions ? line({ type: "derived-from", v: 1, sessionId: self, sessions }) : "")
  + line({ type: "api-request-route", provider: "anthropic", credential: "login", sessionId: self })
  + line({ type: "system", subtype: "compact_boundary", content: "Conversation compacted", timestamp: "2026-12-14T11:10:03.420Z", uuid: "1955988b" })
  + line({ type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation." } });
//  옛 대화 파일 — 본문 + 실측 꼬리(… assistant · turn_duration · attachment · cost-state · continued-in).
const oldOf = (next, { bodyBytes = 2000, after = "" } = {}) =>
  line({ type: "user", message: { role: "user", content: "가".repeat(Math.max(1, Math.floor(bodyBytes / 3))) } })
  + line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "맞는 지적입니다." }] } })
  + line({ type: "system", subtype: "turn_duration" })
  + line({ type: "attachment", attachment: { type: "session_cron_carry", tasks: [] } })
  + line({ type: "cost-state" })
  + (next ? line({ type: "continued-in", timestamp: "2026-12-15T01:25:01.205Z", sessionId: P, continuedInSessionId: next }) : "")
  + after;
const put = (id, text) => { const p = join(PROJ, `${id}.jsonl`); writeFileSync(p, text); return p; };
const pathOf = (id) => join(PROJ, `${id}.jsonl`);
const payload = (id, over = {}) => ({ session_id: id, transcript_path: pathOf(id), hook_event_name: "PostToolUse", ...over });

//  백그라운드 작업의 훅 env — 박스의 env 를 물려받았고(LIVELY_SESSION_ID · kind=human) 사람이 안 보는 표식을 단다.
const BG = { LIVELY_SESSION_ID: "box-sangmin-yoon-4a21fc7a", LIVELY_SESSION_KIND: "human", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "0" };
const MAIN = { ...BG, CLAUDE_CODE_SESSION_ATTENDED: "1" };
const P_SUB = { ...BG, CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" };
const run = (id, env = BG, extra = {}) => nestedRun({ harnessId: "claude", payload: payload(id), env, ...extra });

//  배선 — 실제 파일을 실제로 읽는다(판정 함수를 갈아 끼우지 않은 기본 경로).
reset();
put(P, oldOf(X)); put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")]));
ok(existsSync(pathOf(P)) && existsSync(pathOf(X)), "배선 — 시험 파일이 임시 자리에 실제로 있다");

{ const cont = claudeContinuationOf(payload(X)), nested = run(X);
  ok(cont === P && nested === false, "A1 ★옮겨 이어 간 작업(derived-from compact·fork + 옛 끝 continued-in) → 안쪽 아님 · 옛 대화 P", { cont, nested }); }

{ reset(); put(P, oldOf(X)); put(X, headOf(X, [cc(P, "subprocess")]));
  ok(claudeContinuationOf(payload(X)) === null && run(X) === true, "A2 셸이 띄운 하위 실행(subprocess) → 안쪽 · null(옛 끝에 continued-in 이 있어도)"); }

{ reset(); put(P, oldOf(null)); put(X, headOf(X, [cc(P, "fork")]));
  ok(claudeContinuationOf(payload(X)) === null && run(X) === true, "A3 복제(fork) — 옛 대화에 continued-in 이 없다 → 안쪽 · null"); }

{ reset(); put(X, headOf(X, [cc(X, "compact")]));
  const r1 = claudeContinuationOf(payload(X));
  put(X, headOf(X, [cc(X, "resume")]));
  const r2 = claudeContinuationOf(payload(X));
  ok(r1 === null && r2 === null && run(X) === true, "A4 자기 자신에서 나온 대화(압축 · resume) → 안쪽 · null", { r1, r2 }); }

{ reset(); put(P, oldOf(X));
  ok(claudeContinuationOf(payload(X)) === null && run(X) === true, "A5 내 대화 파일이 없다(예비 작업 · 첫 훅) → 안쪽 · null"); }

{ reset(); put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")]));
  ok(claudeContinuationOf(payload(X)) === null && run(X) === true, "A6 옛 대화 파일이 없다 → 안쪽 · null"); }

{ reset(); put(P, oldOf(OTHER)); put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")]));
  ok(claudeContinuationOf(payload(X)) === null && run(X) === true, "A7 옛 끝의 continued-in 이 다른 대화를 가리킨다 → 안쪽 · null"); }

{ reset(); put(P, oldOf(X)); put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")]));
  ok(claudeContinuationOf({ session_id: OTHER, transcript_path: pathOf(X) }) === null, "A8 session_id 와 대화 파일 이름이 다르다 → null"); }

{ reset(); put(P, oldOf(X)); put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")]));
  let calls = 0;
  const counted = (p) => { calls++; return claudeContinuationOf(p); };
  const r = nestedRun({ harnessId: "claude", payload: payload(X), env: MAIN, continuationOf: counted });
  ok(r === false && calls === 0, "A9 대화형 본 AI(cli · attended 1) → 안쪽 아님(종전) · 이어짐 판정을 부르지 않는다", { r, calls }); }

{ reset(); put(Q, oldOf(null)); put(X, headOf(X, [cc(Q, "subprocess")]));
  ok(run(X, P_SUB) === true, "A10 `claude -p`(sdk-cli) + subprocess → 안쪽(종전)"); }

{ reset(); put(P, oldOf(X)); put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")]));
  let calls = 0;
  const counted = (p) => { calls++; return claudeContinuationOf(p); };
  const outside = nestedRun({ harnessId: "claude", payload: payload(X), env: { ...BG, LIVELY_SESSION_ID: "" }, continuationOf: counted });
  const notHuman = nestedRun({ harnessId: "claude", payload: payload(X), env: { ...BG, LIVELY_SESSION_KIND: "task" }, continuationOf: counted });
  ok(outside === false && notHuman === false && calls === 0, "A11 박스 밖 · 사람 세션 아님 → 안쪽 아님(종전) · 이어짐 판정을 부르지 않는다", { outside, notHuman, calls }); }

{ reset(); put(P, oldOf(X));
  const full = headOf(X, [cc(P, "compact"), cc(P, "fork")]);
  const cut = full.slice(0, full.indexOf('"derived-from"') + 40);   // derived-from 줄 한가운데서 잘린 머리
  put(X, cut);
  let threw = false, a = "unset", b = "unset", c = "unset", d = "unset", e = "unset";
  try {
    a = claudeContinuationOf(payload(X));
    b = claudeContinuationOf({ session_id: X });                                    // 대화 파일 경로 없음
    c = claudeContinuationOf(payload(X), { readHead: () => "", readTail: () => "" });   // 빈 머리
    put(X, full);
    d = claudeContinuationOf(payload(X), { readTail: () => "" });                  // 빈 끝
    e = claudeContinuationOf(null);
  } catch { threw = true; }
  const thrower = nestedRun({ harnessId: "claude", payload: payload(X), env: BG, continuationOf: () => { throw new Error("boom"); } });
  ok(!threw && [a, b, c, d, e].every((v) => v === null) && derivedParents("", X).length === 0 && saysContinuedIn("", X) === false
    && saysContinuedIn(oldOf(X), "") === false && thrower === true,
    "A12 잘린 줄 · 경로 없음 · 빈 머리 · 빈 끝 · 판정이 던짐 → 던지지 않고 null · 안쪽(종전)", { threw, a, b, c, d, e, thrower }); }

{ reset(); put(P, oldOf(X));
  put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")], { toolsBytes: 9000 }));       // derived-from 이 4KB 밖
  const far = headOf(X, [cc(P, "compact"), cc(P, "fork")], { toolsBytes: 9000 });
  const at = Buffer.byteLength(far.slice(0, far.indexOf('"derived-from"')));
  const inner = claudeContinuationOf(payload(X));
  put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")], { toolsBytes: 70 * 1024 }));  // derived-from 이 64KB 밖
  const outer = claudeContinuationOf(payload(X));
  ok(at > 4096 && inner === P && outer === null, "A13 (경계) derived-from 이 머리 4KB 밖 · 64KB 안 → 찾는다 / 64KB 밖 → 못 찾는다", { at, inner, outer }); }

{ reset(); put(X, headOf(X, [cc(P, "compact"), cc(P, "fork")]));
  put(P, oldOf(X, { bodyBytes: 3 * 1024 * 1024 }));                                    // 3MB 옛 대화 — 끝만 읽는다
  const big = claudeContinuationOf(payload(X));
  put(P, oldOf(X, { after: line({ type: "cost-state", pad: "z".repeat(70 * 1024) }) }));   // continued-in 뒤로 64KB 넘게 더 쌓였다
  const buried = claudeContinuationOf(payload(X));
  ok(big === P && buried === null, "A14 (경계) 큰 옛 파일의 끝 64KB 안 → 찾는다 / continued-in 뒤에 64KB 넘게 쌓임 → 못 찾는다", { big, buried }); }

{ const h = headOf(X, [cc(P, "compact"), cc(P, "fork"), cc(Q, "subprocess")]);
  const both = headOf(X, [cc(Q, "fork"), cc(Q, "subprocess")]);
  const got = derivedParents(h, X), got2 = derivedParents(both, X);
  ok(JSON.stringify(got) === JSON.stringify([P]) && got2.length === 0, "A15 후보는 subprocess 가 아닌 다른 대화만(P) · 같은 id 가 subprocess 이기도 하면 뺀다", { got, got2 }); }

{ const CODEX_PATH = "/Users/lively/.codex/sessions/2026/12/11/rollout-2026-12-11T19-51-06-01a264ba-63a2-7ff2-b313-fc4382f80365.jsonl";
  const execHead = JSON.stringify({ type: "session_meta", payload: { originator: "codex_exec", source: "exec" } }) + "\n";
  const tuiHead = JSON.stringify({ type: "session_meta", payload: { originator: "codex-tui", source: "cli" } }) + "\n";
  const always = () => P;   // 이어짐 판정이 무엇을 답해도
  const exec = nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env: BG, readHead: () => execHead, codexAncestor: () => null, continuationOf: always });
  const tui = nestedRun({ harnessId: "codex", payload: { transcript_path: CODEX_PATH }, env: BG, readHead: () => tuiHead, codexAncestor: () => null, continuationOf: always });
  ok(exec === true && tui === false, "A16 Codex 하네스 — Claude 예외를 적용하지 않는다(exec 는 안쪽 · TUI 는 본 AI · 종전 그대로)", { exec, tui }); }

rmSync(ROOT, { recursive: true, force: true });
console.log(`nested-run-continuation tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
