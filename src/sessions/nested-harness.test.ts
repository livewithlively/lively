// 순수 단위 체크(node:assert) — 세션 안에서 띄운 다른 AI 의 보고·호출을 가르는 판정(#6123).
//  사양(엣지 표 — 행 하나가 시나리오 하나):
//   H1~H4  하네스 이름 정본화: claude-code·claudecode → claude · agy → antigravity · 대소문자 무시 · 모르는 이름·빈 값은 null
//   P1     Codex rollout 경로(실사고 경로 그대로) → codex
//   P2~P4  Claude 대화 경로(맥 · 윈도우 · 테넌트 홈) → claude
//   P5     Claude 서브에이전트 대화(…/<uuid>/subagents/agent-*.jsonl) → null(본 대화가 아니다 · 가리지 않는다)
//   P6     `.claude` 가 아닌 설정 폴더의 Claude 꼴 경로 → null(모르면 가리지 않는다)
//   P7     grok · antigravity · cursor 의 자리 → 그 하네스
//   P8     모르는 경로 · 빈 값 → null
//   R1~R3  보고한 하네스: 훅이 밝힌 값이 경로보다 먼저 · 밝힌 값이 모르는 이름이면 경로 · 둘 다 없으면 null
//   F1     ★실사고: Claude 박스 + Codex 보고(옛 훅 — 경로만) → 다른 하네스
//   F2~F7  같은 하네스·셸 박스·모르는 박스·모르는 보고는 가리지 않는다 · MCP 신원(claude-code)도 같은 하네스로 본다
//   G1~G5  라우트가 쓰는 답: 다른 하네스면 200 «적지 않음» 답 · 박스 하네스·행 없음·모름은 null
//   N1     세션 도구가 돌려주는 말에 바깥·안쪽 하네스 이름이 든다
// 실행: npm run build && node dist/sessions/nested-harness.test.js
import assert from "node:assert/strict";
import { harnessKeyOf, harnessOfTranscriptPath, reportedHarness, isForeignHarness, foreignCallerNote, foreignReportReply, FOREIGN_REPORT_REPLY } from "./nested-harness.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

const CLAUDE_CONV = "c2063b7d-4432-41d0-b4bc-ec7df7801c32";
const CODEX_ROLLOUT = "/Users/lively/.codex/sessions/2026/12/11/rollout-2026-12-11T19-51-06-01a264ba-63a2-7ff2-b313-fc4382f80365.jsonl";
const CLAUDE_MAC = `/Users/lively/.claude/projects/-Users-lively-workspace-project-6110/${CLAUDE_CONV}.jsonl`;

// ── H 하네스 이름 정본화 ─────────────────────────────────────────────────────────
t("H1 claude-code · claudecode → claude (MCP 접속 신원과 박스 행의 이름이 다르다)", () => {
  assert.equal(harnessKeyOf("claude-code"), "claude");
  assert.equal(harnessKeyOf("claudecode"), "claude");
  assert.equal(harnessKeyOf("claude"), "claude");
});
t("H2 agy → antigravity", () => assert.equal(harnessKeyOf("agy"), "antigravity"));
t("H3 대소문자·앞뒤 공백을 무시한다", () => assert.equal(harnessKeyOf("  Codex "), "codex"));
t("H4 모르는 이름 · 빈 값 · null 은 null(추측하지 않는다)", () => {
  assert.equal(harnessKeyOf("gpt-cli"), null);
  assert.equal(harnessKeyOf(""), null);
  assert.equal(harnessKeyOf(null), null);
  assert.equal(harnessKeyOf(undefined), null);
});

// ── P 대화 파일 경로의 하네스 ────────────────────────────────────────────────────
t("P1 Codex rollout 경로(실사고 경로) → codex", () => assert.equal(harnessOfTranscriptPath(CODEX_ROLLOUT), "codex"));
t("P2 Claude 대화 경로(맥) → claude", () => assert.equal(harnessOfTranscriptPath(CLAUDE_MAC), "claude"));
t("P3 Claude 대화 경로(윈도우 역슬래시) → claude", () => {
  assert.equal(harnessOfTranscriptPath(`C:\\Users\\yoon\\.claude\\projects\\-x\\${CLAUDE_CONV}.jsonl`), "claude");
});
t("P4 Claude 대화 경로(테넌트 홈) → claude", () => {
  assert.equal(harnessOfTranscriptPath(`/var/lib/lvly/tenants/lively-46e3/homes/box_yoon/.claude/projects/-srv-work/${CLAUDE_CONV}.jsonl`), "claude");
});
t("P5 Claude 서브에이전트 대화 → null(본 대화가 아니다)", () => {
  assert.equal(harnessOfTranscriptPath(`/Users/lively/.claude/projects/-x/${CLAUDE_CONV}/subagents/agent-a1b2.jsonl`), null);
});
t("P6 `.claude` 가 아닌 설정 폴더 → null(모르면 가리지 않는다)", () => {
  assert.equal(harnessOfTranscriptPath(`/home/u/.config/claude-isolated/projects/-x/${CLAUDE_CONV}.jsonl`), null);
});
t("P7 grok · antigravity · cursor 의 자리 → 그 하네스", () => {
  assert.equal(harnessOfTranscriptPath("/home/u/.grok/sessions/abc123/updates.jsonl"), "grok");
  assert.equal(harnessOfTranscriptPath("/home/u/.gemini/antigravity-cli/brain/abc/transcript.jsonl"), "antigravity");
  assert.equal(harnessOfTranscriptPath("/home/u/.gemini/antigravity-cli/brain/abc/transcript_full.jsonl"), "antigravity");
  assert.equal(harnessOfTranscriptPath("/home/u/.cursor/projects/-x/agent-transcripts/abc.jsonl"), "cursor");
});
t("P8 모르는 경로 · 빈 값 → null", () => {
  assert.equal(harnessOfTranscriptPath("/tmp/x.jsonl"), null);
  assert.equal(harnessOfTranscriptPath(""), null);
  assert.equal(harnessOfTranscriptPath(null), null);
});

// ── R 보고한 하네스 ──────────────────────────────────────────────────────────────
t("R1 훅이 밝힌 하네스가 경로보다 먼저다", () => assert.equal(reportedHarness("codex", CLAUDE_MAC), "codex"));
t("R2 밝힌 값이 모르는 이름이거나 문자열이 아니면 경로의 꼴을 쓴다", () => {
  assert.equal(reportedHarness("gpt-cli", CODEX_ROLLOUT), "codex");
  assert.equal(reportedHarness(42, CODEX_ROLLOUT), "codex");
});
t("R3 둘 다 없으면 null", () => assert.equal(reportedHarness(undefined, null), null));

// ── F 다른 하네스 판정 ──────────────────────────────────────────────────────────
t("F1 ★실사고: Claude 박스 + 하네스를 안 밝힌 옛 Codex 훅의 보고(경로만) → 다른 하네스", () => {
  assert.equal(isForeignHarness("claude", reportedHarness(undefined, CODEX_ROLLOUT)), true);
});
t("F2 Claude 박스 + 그 박스 Claude 의 보고 → 같은 하네스(종전대로 받는다)", () => {
  assert.equal(isForeignHarness("claude", reportedHarness("claude", CLAUDE_MAC)), false);
  assert.equal(isForeignHarness("claude", reportedHarness(undefined, CLAUDE_MAC)), false);
});
t("F3 셸 박스는 가리지 않는다(사람이 손으로 무엇이든 띄우는 자리)", () => {
  assert.equal(isForeignHarness("shell", "codex"), false);
  assert.equal(isForeignHarness("shell", "claude"), false);
});
t("F4 박스 하네스를 모르면 가리지 않는다", () => {
  assert.equal(isForeignHarness(null, "codex"), false);
  assert.equal(isForeignHarness("", "codex"), false);
  assert.equal(isForeignHarness("mystery", "codex"), false);
});
t("F5 보고한 하네스를 모르면 가리지 않는다(옛 훅 · 모르는 경로)", () => {
  assert.equal(isForeignHarness("claude", null), false);
  assert.equal(isForeignHarness("claude", reportedHarness(undefined, "/tmp/x.jsonl")), false);
});
t("F6 Codex 박스 + MCP 신원 claude-code(안에서 띄운 Claude) → 다른 하네스", () => {
  assert.equal(isForeignHarness("codex", "claude-code"), true);
});
t("F7 Claude 박스 + MCP 신원 claude-code → 같은 하네스", () => {
  assert.equal(isForeignHarness("claude", "claude-code"), false);
});

// ── G 라우트가 쓰는 답(foreignReportReply) — 박스 행 · 밝힌 하네스 · 경로를 받아 «돌려보낼 답» 또는 null ─────────────
t("G1 ★실사고: Claude 박스 행 + 옛 Codex 훅의 보고(경로만) → 200 으로 보낼 «적지 않음» 답", () => {
  assert.deepEqual(foreignReportReply({ harness: "claude" }, undefined, CODEX_ROLLOUT), { ok: false, ignored: "foreign-harness" });
});
t("G2 새 훅이 밝힌 하네스만 있는 보고(/active · /last-prompt — 경로 없음) → 다른 하네스면 답", () => {
  assert.deepEqual(foreignReportReply({ harness: "claude" }, "codex"), FOREIGN_REPORT_REPLY);
});
t("G3 박스 하네스의 보고 → null(종전대로 적는다)", () => {
  assert.equal(foreignReportReply({ harness: "claude" }, "claude", CLAUDE_MAC), null);
  assert.equal(foreignReportReply({ harness: "codex" }, "codex", CODEX_ROLLOUT), null);
});
t("G4 박스 행이 없으면 null(노드 세션의 행이 아직 없을 때 — 종전 경로가 받는다)", () => {
  assert.equal(foreignReportReply(null, "codex", CODEX_ROLLOUT), null);
  assert.equal(foreignReportReply(undefined, "codex"), null);
});
t("G5 하네스를 안 밝히고 경로도 없는 보고 → null(옛 훅의 /active — 모르면 가리지 않는다)", () => {
  assert.equal(foreignReportReply({ harness: "claude" }, undefined), null);
});

// ── N 돌려주는 말 ────────────────────────────────────────────────────────────────
t("N1 바깥·안쪽 하네스 이름이 말에 든다", () => {
  const s = foreignCallerNote("claude", "codex");
  assert.ok(s.includes("Claude Code") && s.includes("Codex"), s);
});

console.log(`nested-harness tests passed (${pass})`);
