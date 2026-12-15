// 이어받을 대화가 그 기계에 있나(#3870 세 값) — 복원 · 복제가 «새 대화로 열까 · 그 id 로 열까 · 피커» 를 가르는 근거 (#6302).
//  표의 한 행 = 시험 하나. ★ 행이 #6302 가 바꾸는 자리다: Codex 도 훅이 보고한 대화 파일 경로로 잰다.
//  종전엔 claude 가 아니면 무조건 «모른다» 였다 — 대화 파일이 지워진 Codex 세션도 `codex resume <id>` 로 띄워졌고(곧바로 죽는다),
//  복제는 «복제했다» 고 답한 뒤 빈 세션이 떴으며, 새 세션에 옛 대화 id 가 «이 대화를 도는 세션» 으로 적혔다(routes.ts #3891 거짓 매핑).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkResumeTranscript, type ResumeCheckDeps, type ResumeCheckSt } from "./resume-check.js";

const CLAUDE_ID = "dd17f75c-f920-4883-ad9a-7cbc2000bd50";
const CODEX_ID = "01a2752c-fc1f-7cf1-8e91-3c4afcf1f1e0";
const home = path.join(os.tmpdir(), "resume-check-home");
const rollout = path.join(home, ".codex", "sessions", "2026", "12", "15", `rollout-2026-12-15T00-30-12-${CODEX_ID}.jsonl`);

/** 가짜 자리 — sizes 에 있는 경로만 «있다»(크기), 그 밖은 «없다»(null). throws 면 중계 실패. */
const deps = (sizes: Record<string, number>, o: { kind?: string | null; throws?: boolean } = {}): ResumeCheckDeps & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    stat: async (f) => { asked.push(f); if (o.throws) throw new Error("relay down"); return f in sizes ? sizes[f] : null; },
    nodeKind: async () => (o.kind === undefined ? "worker" : o.kind),
    homes: () => [home],
  };
};
const codexSt = (o: Partial<ResumeCheckSt> = {}): ResumeCheckSt => ({ harness: "codex", dir: "/w/project/1", owner: "yoon", transcript_path: rollout, ...o });

// ── claude — 종전 그대로(회귀 방지) ───────────────────────────────────────────────
test("R1 claude — 작업 폴더를 모르면 «모른다»(규약으로 파일 자리를 못 짚는다)", async () => {
  assert.equal(await checkResumeTranscript({ harness: "claude", dir: "", owner: "yoon" }, CLAUDE_ID, null, deps({})), "unknown");
});

test("R2 claude — 규약 자리에 있으면 «있다» · 없거나 0바이트면 «없다»", async () => {
  //  claude 의 뿌리는 실제 홈 기준이라(locate.ownerHomes), 가짜 stat 은 «그 대화 id 의 파일» 이면 답한다.
  const any = (size: number | null): ResumeCheckDeps => ({ stat: async (f) => (f.endsWith(`${CLAUDE_ID}.jsonl`) ? size : null), nodeKind: async () => "worker" });
  const st = { harness: "claude", dir: "/w/project/1", owner: "yoon" };
  assert.equal(await checkResumeTranscript(st, CLAUDE_ID, null, any(10)), "present");
  assert.equal(await checkResumeTranscript(st, CLAUDE_ID, null, any(null)), "absent");
  assert.equal(await checkResumeTranscript(st, CLAUDE_ID, null, any(0)), "absent", "0바이트는 하네스가 못 읽는다");
});

// ── ★ codex — 훅이 보고한 대화 파일 경로가 유일한 증거다(규약 경로가 없다: 이름에 시각이 든다) ─────────────
test("R3 ★ codex — 보고된 rollout 이 그 자리에 있으면 «있다»", async () => {
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, null, deps({ [rollout]: 120 })), "present");
});

test("R4 ★ codex — 보고된 rollout 이 없으면 «없다»(곧 죽을 `codex resume <id>` 대신 새 대화 · 복제는 거절)", async () => {
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, null, deps({})), "absent");
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, null, deps({ [rollout]: 0 })), "absent", "0바이트");
});

test("R5 codex — 경로를 모르면 «모른다»(이름에 시각이 들어 경로를 만들 수 없다)", async () => {
  const d = deps({ [rollout]: 120 });
  assert.equal(await checkResumeTranscript(codexSt({ transcript_path: null }), CODEX_ID, null, d), "unknown");
  assert.deepEqual(d.asked, [], "재지도 않는다");
});

test("R6 codex — 보고된 경로가 **다른 대화의 것**이면 «모른다»(그 파일이 없다고 이 대화가 없는 게 아니다)", async () => {
  const other = rollout.replace(CODEX_ID, "01a27535-566a-79b1-9fe1-9fddf95857a5");
  assert.equal(await checkResumeTranscript(codexSt({ transcript_path: other }), CODEX_ID, null, deps({})), "unknown");
});

test("R7 codex — 그 주인의 codex 뿌리 밖 · 정규화 안 된 경로는 «모른다» — 절대 «없다» 로 접지 않는다", async () => {
  const outside = path.join(os.tmpdir(), "elsewhere", path.basename(rollout));
  assert.equal(await checkResumeTranscript(codexSt({ transcript_path: outside }), CODEX_ID, null, deps({})), "unknown");
  const dotted = `${home}/.codex/sessions/2026/../2026/12/15/${path.basename(rollout)}`;   // path.join 은 `..` 를 접어 버린다 — 글자 그대로
  assert.equal(await checkResumeTranscript(codexSt({ transcript_path: dotted }), CODEX_ID, null, deps({})), "unknown");
});

test("R8 codex — 사람 PC 노드 · 모르는 노드는 «모른다» · 세션호스트(worker)는 잰다", async () => {
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, "macmini", deps({}, { kind: "member" })), "unknown");
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, "ghost", deps({}, { kind: null })), "unknown");
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, "host-1", deps({ [rollout]: 5 }, { kind: "worker" })), "present");
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, "host-1", deps({}, { kind: "worker" })), "absent");
});

test("R9 codex — 중계 실패는 «못 봤다»(#2257)", async () => {
  assert.equal(await checkResumeTranscript(codexSt(), CODEX_ID, null, deps({}, { throws: true })), "unknown");
});

test("R10 규약을 모르는 하네스는 종전대로 «모른다»", async () => {
  for (const harness of ["antigravity", "grok", "cursor", "opencode", "shell"]) {
    assert.equal(await checkResumeTranscript(codexSt({ harness }), CODEX_ID, null, deps({ [rollout]: 120 })), "unknown", harness);
  }
});

test("배선 — 라우트(복원 · 복제)가 이 판정을 쓰고, 그 안에 claude 전용 잠금이 다시 생기지 않는다", () => {
  const src = fs.readFileSync(new URL("./routes.js", import.meta.url).pathname.replace("/dist/", "/src/").replace(/\.js$/, ".ts"), "utf8");
  const at = src.indexOf("async function resumeTranscriptCheck(");
  assert.ok(at > 0, "라우트의 판정 함수를 찾는다");
  const body = src.slice(at, src.indexOf("\n}\n", at));
  assert.match(body, /checkResumeTranscript\(/, "몸통은 resume-check 한 벌");
  assert.doesNotMatch(body, /!== "claude"\) return "unknown"/, "하네스 잠금은 resume-check 안에서만 가른다");
});
