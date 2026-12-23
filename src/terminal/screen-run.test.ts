// #4502 — «아직 안 끝난 세션» 을 화면으로 읽는다(어댑터 run · phase.resolveAgentPhase 5번 · 목록 배선).
//
//  신고(원준님 2026-09-30): «이 세션 아직 분명히 안 끝났는데 파란색 점이 안 깜빡여» — 세션 box-wonjoon-jang-4b1b4cd6.
//  그 세션의 화면(맥미니 노드, 읽기 전용 캡처):
//    ⏺ PR이 머지 대기열 3번째에 들어갔어요. 머지되면 바로 이미지를 굽고 롤하겠습니다.
//    ✻ Cogitated for 45s · done 5:50 PM · 1 shell still running
//  턴은 17:50 에 끝났고(Stop 훅 = idle 보고) AI 는 백그라운드 셸이 끝나면 스스로 이어 간다. 목록은 idle · working=false.
//  같은 날 확인한 두 번째 구멍: Claude Code 2.1.285 는 pane 제목에 스피너를 안 그린다(도는 세션 4개 · 2분 표본 전부 «✳»).
//   그래서 도구 하나가 10분 넘게 돌거나 훅이 안 걸린 도구만 쓰는 턴도 보고가 만료되면 idle 로 떨어진다.
//
//  표의 화면은 **실측 원문**이다(빈 줄만 뺐다). 실측에서 한 칸을 비튼 행은 비튼 방식을, 지어낸 행은 그렇다고 적었다.
//  행 이름이 곧 엣지 표다 — R 화면 판정(claude) · A 하네스 표 · S 한 화면 두 판정 · E 행에 주는 것 · P 우선순위 · W 배선.
//  사이드바 점이 background 를 «작업 중» 으로 그리는 표는 scripts/session-status.test.mjs ㉓~㉗.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { claudeRun } from "./harness-io/claude.js";
import { harnessIo } from "./harness-io/adapter.js";
import { detectRun, readScreen, screenRunEffects, resolveAgentPhase, screenReadPlan, STOPPED_SETTLE_SEC, WAITING_SETTLE_SEC, PHASE_TTL_SEC, parseReportedPhase, formatReportedPhase, backgroundHolds } from "./phase.js";
import { RUN_FROM_SCREEN_LINES } from "./harness-io/screen-run.js";
import { projectNodeSession } from "../node/protocol.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

const RULE = "─".repeat(118);
const lines = (s: string): string[] => s.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "");

// ── 실측 화면(Claude Code 2.1.289 · 폭 110) — #3870 ──
const RULE110 = "─".repeat(110);
//  답을 흘려 쓰는 중에 «abc» 를 치고 Esc 한 번.
const STOPPED = [
  "  The fundamental cause of tides lies in the gravitational attraction between celestial bodies—primarily the",
  "  Moon and the Sun,",
  "  ⎿  Interrupted · What should Claude do instead?",
  RULE110, "❯ abc", RULE110,
  "  ⏸ manual mode on · 1 shell",
].join("\n");
//  턴이 끝난 뒤 «abc test» 를 쳐 둠 — 푸터에서 «? for shortcuts» 가 사라진다.
const TYPED_DONE = [
  "❯ say hi in one word", "⏺ Hello!", "✻ Cogitated for 5s · done 2:57 PM",
  RULE110, "❯ abc test", RULE110,
  "  ⏸ manual mode on",
].join("\n");
//  답을 흘려 쓰는 중에 «abc» 를 침 — 스피너 줄이 없고 푸터에서 «esc to interrupt» 가 사라진다.
const TYPED_STREAMING = [
  "  shaped human civilization and continue to influence our world in ways both visible and subtle.",
  "  The Gravitational Foundations of Tides",
  RULE110, "❯ abc", RULE110,
  "  ⏸ manual mode on · 1 shell",
].join("\n");

// ── 실측 화면(Claude Code 2.1.285) ──
//  R1 도는 턴 — 이 세션 자신(맥북에어, 도구 실행 중).
const TURN = [
  "⏺ Capturing bottom of busy and idle panes",
  "  ⎿  $ echo \"=== MINE (busy, tool running)\"; tmux capture-pane -p -t box-wonjoon-jang-23544062 | grep -v '^\\s*$' | tail",
  "✽ Architecting… (6m 28s · ↓ 17.8k tokens)",
  RULE, "❯ ", RULE,
  "  ⏵⏵ bypass permissions on · 1 shell · esc to interrupt · ← 1 agent · ↓ to manage",
].join("\n");
//  R2 도는 턴 — 스피너 밑에 팁 줄이 붙은 모양(box-wonjoon-jang-effa1255).
const TURN_TIP = [
  "     '.[]|[.databaseId,.status,.conclusion,.displayTitle,.createdAt]|@tsv'",
  "✽ Osmosing… (running PreToolUse hook · 1h 10m 39s · ↓ 270.1k tokens)",
  "  ⎿  Tip: Use /clear to start fresh when switching topics and free up context",
  RULE, "❯ ", RULE,
  "  ⏵⏵ bypass permissions on · 1 shell · esc to interrupt · ← 1 agent · ↓ to manage",
].join("\n");
//  R3 ★ 신고된 세션 — 턴은 끝났고 백그라운드 셸이 남았다(box-wonjoon-jang-4b1b4cd6, 맥미니).
const BACKGROUND = [
  "⏺ PR이 머지 대기열 3번째에 들어갔어요. 머지되면 바로 이미지를 굽고 롤하겠습니다.",
  "✻ Cogitated for 45s · done 5:50 PM · 1 shell still running",
  RULE, "❯ 프리뷰 링크 먼저 줘봐 직접 볼게", RULE,
  "  ⏵⏵ bypass permissions on · 1 shell · ← for agents · ↓ to manage",
].join("\n");
//  R4 끝난 턴 — 남은 작업 없음(box-wonjoon-jang-92b02ea7). 오른쪽 정렬 안내 줄이 완료 줄과 입력창 사이에 낀다.
const DONE = [
  "  둘 다 답을 못 받아서 그대로 뒀어요. 이메일 표시는 서버 작업이 필요합니다.",
  "  작업 기록과 지식 me-modal-copy-layout-asbuilt-4135는 #4135에 연결해 뒀어요.",
  "✻ Worked for 47m 43s · done 9:20 PM",
  "                                                                                                           new task? /clear to save 721.6k tokens",
  RULE, "❯ 이메일 표시도 서버 작업해서 넣어줘", RULE,
  "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ⧉ profile-modal-review · ← 1 agent",
].join("\n");

t("R1 도는 턴(푸터 «esc to interrupt») → turn", () => assert.equal(claudeRun(lines(TURN)), "turn"));
t("R2 스피너 밑 팁 줄이 붙어도 → turn", () => assert.equal(claudeRun(lines(TURN_TIP)), "turn"));
t("R3 ★ 턴이 끝났는데 백그라운드 셸이 남았다(신고 화면) → background", () => assert.equal(claudeRun(lines(BACKGROUND)), "background"));
t("R4 끝난 턴·남은 작업 없음 → null(대기)", () => assert.equal(claudeRun(lines(DONE)), null));
// ── #3870 — 끊은 턴 · 입력창에 글자가 있을 때(실측 Claude Code 2.1.289, 2026-10-05, 맥미니 격리 tmux) ──
t("R20 ★ 끊은 턴(입력창 바로 위 «⎿ Interrupted») → stopped — 입력창이 비었든 글자가 있든", () => {
  assert.equal(claudeRun(lines(STOPPED)), "stopped");
  assert.equal(claudeRun(lines(STOPPED.replace("❯ abc", "❯ ").replace("manual mode on · 1 shell", "manual mode on · ? for shortcuts · ← for agents"))), "stopped");
});
t("R21 끊은 뒤 다음 지시가 돈다(Interrupted 줄 밑에 새 줄 · 푸터 «esc to interrupt») → turn", () => {
  assert.equal(claudeRun(lines(STOPPED.replace(RULE110 + "\n❯ abc", "❯ 다시 해 줘\n✽ Honking… (6s · ↓ 326 tokens · thinking)\n" + RULE110 + "\n❯ ").replace("manual mode on · 1 shell", "manual mode on · esc to interrupt · ← for agents"))), "turn");
});
t("R22 «Interrupted» 가 입력창 바로 위가 아니다(그 밑에 답이 더 쌓였다) · 도구 결과 꼴(⎿)이 아니다(대화 글) → stopped 가 아니다", () => {
  assert.equal(claudeRun(lines(STOPPED.replace(RULE110 + "\n❯ abc", "⏺ 네, 다시 할게요.\n✻ Worked for 8s · done 2:59 PM\n" + RULE110 + "\n❯ abc"))), null);
  assert.equal(claudeRun(lines(STOPPED.replace("  ⎿  Interrupted · What should Claude do instead?", "  Interrupted · What should Claude do instead?"))), null);
});
t("R23 입력창에 글자가 있고 끝난 턴(푸터 안내가 통째로 없다) → null — «안내 없음» 은 아무 근거가 아니다", () => {
  assert.equal(claudeRun(lines(TYPED_DONE)), null);
});
t("R24 입력창에 글자가 있고 답을 흘려 쓰는 중(스피너 줄도 푸터 안내도 없다) → null(모른다 — 훅 보고가 받친다) · stopped 로 읽지 않는다", () => {
  assert.equal(claudeRun(lines(TYPED_STREAMING)), null);
});

// ── 모양을 한 칸씩 비튼 행 ──
t("R5 ★ 좁은 창에서 푸터가 잘려도 스피너 줄이 있으면 → turn(R1 에서 푸터의 «esc to interrupt» 를 뺐다)", () => {
  assert.equal(claudeRun(lines(TURN.replace(" · esc to interrupt", ""))), "turn");
});
t("R6 ★ 완료 줄이 좁은 창에서 접혀 «still running» 이 다음 줄로 넘어가도 → background(R3 을 접었다)", () => {
  assert.equal(claudeRun(lines(BACKGROUND.replace(" · 1 shell still running", " · 1 shell\n  still running"))), "background");
});
t("R7 ★ 대화 본문에 «still running» 이 있어도 완료 줄이 아니면 세지 않는다(R4 의 본문 줄을 ⏺ 줄로 바꿨다)", () => {
  const s = DONE.replace("  작업 기록과 지식", "⏺ 빌드가 still running 이라 기다렸다가 작업 기록과 지식")
    .replace("✻ Worked for 47m 43s · done 9:20 PM\n", "");   // 완료 줄이 스크롤로 빠진 모양 — 본문 줄이 입력창 바로 위에 선다
  assert.equal(claudeRun(lines(s)), null);
});
t("R8 ★ 입력 중인 도는 턴 — 푸터가 «enter to interrupt and send» 로 바뀌어도 → turn(문구는 2.1.285 번들 원문 · 스피너 줄은 뺐다)", () => {
  const s = TURN.replace("esc to interrupt", "enter to interrupt and send · ctrl+x then enter to queue").replace("✽ Architecting… (6m 28s · ↓ 17.8k tokens)\n", "");
  assert.equal(claudeRun(lines(s)), "turn");
});
t("R9 백그라운드 에이전트만 남은 완료 줄 «Waiting for … to finish» → background(문구는 2.1.285 번들 렌더 코드 원문)", () => {
  assert.equal(claudeRun(lines(BACKGROUND.replace("✻ Cogitated for 45s · done 5:50 PM · 1 shell still running", "✻ Waiting for 1 background agent to finish"))), "background");
});
t("R10 옛 판의 둥근 입력 상자 — 스피너 줄에 «esc to interrupt» (지어낸 화면: 옛 판 모양 · 괄호 앞 말줄임 없음)", () => {
  assert.equal(claudeRun(lines("⏺ 읽는 중\n✻ Thinking (12s · esc to interrupt)\n╭──────────╮\n│ >        │\n╰──────────╯\n  ? for shortcuts")), "turn");
});
t("R11 입력창이 안 보이는 화면(승인 대화상자)·빈 꼬리는 모른다 → null", () => {
  assert.equal(claudeRun(lines(" Do you want to create hello.txt?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend")), null);
  assert.equal(claudeRun([]), null);
});
t("R13 ★ 대화 본문의 «to interrupt»·«…(» 는 턴 표시가 아니다(R4 의 완료 줄을 본문 줄로 바꿨다 — ⏺ 답 · 옛 판 > 입력 메아리 · 글자로 시작하는 줄)", () => {
  for (const line of ["⏺ 푸터에 esc to interrupt 가 보이면 도는 중입니다", "> 로딩…(중)", "Stop hook running… (2s)"]) {
    assert.equal(claudeRun(lines(DONE.replace("✻ Worked for 47m 43s · done 9:20 PM", line))), null, line);
  }
});
t("R12 경계 — 가로줄이 하나만 보이면(입력창을 못 짚는다) 모른다 → null(R1 의 윗 가로줄을 뺐다)", () => {
  const one = TURN.replace(`${RULE}\n❯ \n`, "❯ \n");
  assert.equal(lines(one).filter((l) => l.startsWith("─")).length, 1, "배선: 가로줄이 정확히 하나");
  assert.equal(claudeRun(lines(one)), null);
});

// ── 하네스 표 — 어댑터가 run 을 답하고, detectRun 이 꼬리를 잘라 그 답을 쓴다 ──
t("A1 어댑터 표: claude 는 claudeRun · codex 화면 busy → turn · ready → null · shell 은 null", () => {
  assert.equal(harnessIo("claude")?.run, claudeRun);
  assert.equal(harnessIo("codex")?.run?.(lines("› 현재 폴더에서 ls -la 를 실행해서 보여줘\n• Working (2s • esc to interrupt)\n› Explain this codebase\n  gpt-5.6-terra medium · ~/box/yoon")), "turn");
  assert.equal(harnessIo("codex")?.run?.(lines("  Tip: Press ctrl+t to open the full transcript.\n› Ask Codex to do anything\n  GPT-5.6-Terra medium · /work/box-yoon-1")), null);
  assert.equal(harnessIo("shell")?.run, null);
});
t("A2 ★ detectRun — 입력창에 16줄을 쳐 둬도(대기 판정의 14줄 꼬리 밖) 완료 줄을 읽는다 · run 이 없는 하네스는 모른다", () => {
  const typed = Array.from({ length: 16 }, (_, i) => `  입력 ${i + 1}번째 줄`).join("\n");
  const pane = BACKGROUND.replace("❯ 프리뷰 링크 먼저 줘봐 직접 볼게", `❯ 프리뷰 링크 먼저 줘봐\n${typed}`);
  assert.equal(detectRun(pane, harnessIo("claude")?.run), "background");
  assert.equal(detectRun(pane, null), null);
});

t("A3 ★ 다른 하네스는 맨 아래 몇 줄의 표시만 믿는다 — 본문에 남은 «esc to interrupt» 는 턴이 아니다(격리 리뷰 재현 모양)", () => {
  const codexIdle = "  Tip: Press ctrl+t to open the full transcript.\n› Ask Codex to do anything\n  GPT-5.6-Terra medium · /work/box-yoon-1";
  const stale = ["• Ran rg 'esc to interrupt' src", "  └ src/terminal/phase.ts: esc to interrupt", ...Array.from({ length: RUN_FROM_SCREEN_LINES }, (_, i) => `    결과 ${i + 1}`)].join("\n");
  const pane = `${stale}\n${codexIdle}`;
  assert.equal(detectRun(pane, harnessIo("codex")?.run), null, "창 밖 본문");
  assert.equal(harnessIo("codex")?.screen?.(lines(pane).slice(-14)), "busy", "배선: 종전 screen 꼬리(14줄)는 이 화면을 busy 로 읽는다 — 그래서 창을 줄였다");
  const busy = "› 현재 폴더에서 ls -la 를 실행해서 보여줘\n• Working (2s • esc to interrupt)\n› Explain this codebase\n  gpt-5.6-terra medium · ~/box/yoon";
  assert.equal(detectRun(`${stale}\n${busy}`, harnessIo("codex")?.run), "turn", "도는 표시는 맨 아래에 있다");
  //  창 안(맨 아래 3줄)의 인용 — 재검토 재현 모양. 상태줄은 «(경과 시간 • esc to interrupt)» 괄호 모양이라 인용과 갈린다.
  const quoted = `• 화면의 «esc to interrupt» 표시로 도는 중인지 봅니다\n${codexIdle}`;
  assert.equal(detectRun(quoted, harnessIo("codex")?.run), null, "맨 아래의 인용");
  assert.equal(harnessIo("codex")?.screen?.(lines(quoted)), "busy", "배선: screen 은 이 화면을 busy 로 읽는다 — run 이 따로 좁게 본다");
});

// ── 한 화면 두 판정(phase.readScreen) ──
t("S1 ★ 사람이 답할 화면이면 실행 상태를 내지 않는다 — 스피너 줄과 승인 대화상자가 함께 보여도(지어낸 화면: 격리 리뷰 재현 모양)", () => {
  const pane = ["✽ Architecting… (6m 28s · ↓ 17.8k tokens)", RULE, " Do you want to create hello.txt?", " ❯ 1. Yes", "   2. No", RULE, " Esc to cancel · Tab to amend"].join("\n");
  assert.equal(claudeRun(lines(pane)), "turn", "배선: 실행 판정기만 보면 이 화면은 turn 이다");
  assert.deepEqual(readScreen(pane, harnessIo("claude")), { waiting: true, run: null, answered: false });
  assert.deepEqual(readScreen(BACKGROUND, harnessIo("claude")), { waiting: false, run: "background", answered: true });
  assert.deepEqual(readScreen(TURN, null), { waiting: false, run: null, answered: false }, "하네스를 모르면 실행 상태도 · 답했는지도 모른다");
});

// ── #6787 답을 고른 뒤 — 화면이 «묻는 창이 없다» 를 확실히 말하나(readScreen answered) ──
//  실측 2026-12-23(Claude Code 2.1.357, 격리 tmux 118x40): 승인 창 → «1» → 1초 뒤 · 도구가 도는 중에 글을 침 · 질문 창 → «1» → 0.7초 뒤.
const RULE_ASK = "─".repeat(118);
const ASK_APPROVE = [
  "⏺ Sleeping 25 seconds, redirecting output to out.txt",
  "  ⎿  $ python3 -c \"import time;time.sleep(25)\" > out.txt",
  RULE_ASK, " Bash command", " Sleep 25 seconds, redirecting output to out.txt", "╌".repeat(118),
  " python3 -c \"import time;time.sleep(25)\" > out.txt", "╌".repeat(118),
  " Do you want to proceed?", " ❯ 1. Yes",
  "   2. Yes, and always allow access to /tmp/probe from this project",
  "   3. Yes, and switch to auto mode · auto mode handles these prompts for you",
  "   4. No", " tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
].join("\n");
const ASK_QUESTION = [
  "❯ Use the AskUserQuestion tool now", RULE_ASK, "  Ask · Color", "  Which color?", "  ❯ 1. Red", "       Choose red", "    2. Blue", "       Choose blue",
  "    3. Type something else", "  ↑/↓ to navigate · enter to select · esc to cancel",
].join("\n");
const ASK_TRUST = [
  RULE_ASK, " Trust this folder?", " /tmp/probe", " Files here can run code without asking. Learn more", " ❯ No, exit", "   Yes, I trust this folder", " enter to confirm · esc to cancel",
].join("\n");
const ANSWERED_RUNNING = [
  "  Sleeping 25 seconds, redirecting output to out.txt", "  ⎿  $ python3 -c \"import time;time.sleep(25)\" > out.txt", "✳ Precipitating… (2s · ↓ 110 tokens)",
  RULE_ASK, "❯ ", RULE_ASK, "  ⏸ manual mode on · esc to interrupt",
].join("\n");
const ANSWERED_TYPED = ANSWERED_RUNNING.replace("❯ ", "❯ 1. hello typed").replace(" · esc to interrupt", "");
const ANSWERED_DONE = [
  "⏺ Answered Claude's questions:", "  ⎿  · Which color? → Red", "⏺ Red", "✻ Baked for 2s · done 6:21 PM", RULE_ASK, "❯ ", RULE_ASK, "  ⏸ manual mode on · ? for shortcuts",
].join("\n");
//  신고 화면(원준님 2026-12-23, 윈도 PowerShell 승인 뒤) — 푸터 원문.
const ANSWERED_AUTO = ANSWERED_RUNNING.replace("  ⏸ manual mode on · esc to interrupt", "  ▶▶ auto mode on (shift+tab to cycle) · esc to interrupt");
const claudeScreen = (pane: string): ReturnType<typeof readScreen> => readScreen(pane, harnessIo("claude"));
t("K1 ★ 묻는 창 셋(승인 · 질문 · 폴더 신뢰)이 떠 있으면 waiting — 답했다고 말하지 않는다", () => {
  for (const [name, pane] of Object.entries({ ASK_APPROVE, ASK_QUESTION, ASK_TRUST })) assert.deepEqual(claudeScreen(pane), { waiting: true, run: null, answered: false }, name);
});
t("K2 ★ 답을 고른 화면 → answered(도구가 도는 중이면 turn 까지) — 신고 화면의 푸터도", () => {
  assert.deepEqual(claudeScreen(ANSWERED_RUNNING), { waiting: false, run: "turn", answered: true });
  assert.deepEqual(claudeScreen(ANSWERED_AUTO), { waiting: false, run: "turn", answered: true });
  assert.deepEqual(claudeScreen(ANSWERED_DONE), { waiting: false, run: null, answered: true });
});
t("K3 입력칸에 번호로 시작하는 글을 쳐 두어도 묻는 창으로 읽지 않는다", () => {
  assert.equal(claudeScreen(ANSWERED_TYPED).answered, true);
});
t("K4 ★ 승인할 명령 글에 입력칸 푸터 문구가 들어 있어도 answered 가 아니다(맨 아래 안내가 이긴다 · 지어낸 화면)", () => {
  const pane = ASK_APPROVE.replace("   2. Yes, and always allow access to /tmp/probe from this project", "   2. Yes, and don't ask again for: grep 'auto mode on (shift+tab to cycle)'");
  assert.equal(claudeScreen(pane).answered, false);
});
t("K5 모르는 화면(빈 화면 · 부팅 · 다른 하네스)은 answered 가 아니다", () => {
  assert.equal(claudeScreen("").answered, false);
  assert.equal(claudeScreen("Loading…").answered, false);
  for (const key of ["grok", "opencode", "antigravity", "cursor", "shell"]) assert.equal(readScreen(ANSWERED_AUTO, harnessIo(key)).answered, false, `${key} — 묻는 창 규칙 미실측`);
});
t("K6 codex — 승인 창이면 아니고, 컴포저가 돌아오면 answered", () => {
  const ask = "  Would you like to run the following command?\n  $ touch /tmp/probe\n› 1. Yes, proceed (y)\n  2. Yes, and don't ask again (p)\n  3. No, and tell Codex what to do differently (esc)\n  Press enter to confirm or esc to cancel";
  const back = "• Working (2s • esc to interrupt)\n› Explain this codebase\n  gpt-5.6-terra medium · ~/box/yoon";
  assert.deepEqual(readScreen(ask, harnessIo("codex")), { waiting: true, run: null, answered: false });
  assert.deepEqual(readScreen(back, harnessIo("codex")), { waiting: false, run: "turn", answered: true });
});

// ── 화면 실행 상태가 행에 주는 것(phase.screenRunEffects) ──
t("E1 turn → 작업 중(working·harnessWorking·마지막 작업 시각) · 표식 없음", () => {
  assert.deepEqual(screenRunEffects("turn", false), { turn: true, background: false, stopped: false });
});
t("E2 ★ background → 표식 하나만(파란 점) — working 이 아니다(리브 2턴·대화창·회수·CP 유휴가 «턴이 돈다» 로 읽는다)", () => {
  assert.deepEqual(screenRunEffects("background", false), { turn: false, background: true, stopped: false });
});
t("E3 모른다 → 아무것도 없다 · app-server 세션은 화면이 정본이 아니다", () => {
  assert.deepEqual(screenRunEffects(null, false), { turn: false, background: false, stopped: false });
  assert.deepEqual(screenRunEffects("turn", true), { turn: false, background: false, stopped: false });
  assert.deepEqual(screenRunEffects("background", true), { turn: false, background: false, stopped: false });
});
t("E4 stopped → 표식 하나(낡은 busy 보고를 누르는 재료) · 작업 중도 백그라운드도 아니다 · app-server 는 아무것도 없다", () => {
  assert.deepEqual(screenRunEffects("stopped", false), { turn: false, background: false, stopped: true });
  assert.deepEqual(screenRunEffects("stopped", true), { turn: false, background: false, stopped: false });
});

// ── 우선순위표(phase.resolveAgentPhase 5번) ──
{
  const T = 1_700_000_000;
  const phase = (i: Partial<Parameters<typeof resolveAgentPhase>[0]>): string =>
    resolveAgentPhase({ reported: null, nowSec: T, spinning: false, scrapedWaiting: false, ...i });
  t("P1 ★ idle 보고(Stop 뒤 턴이 이어짐) + 화면 turn → busy", () => {
    assert.equal(phase({ reported: { phase: "idle", at: T - 60 }, scrapedTurn: true }), "busy");
  });
  t("P2 ★ 만료된 busy 보고(10분 넘는 도구) + 화면 turn → busy", () => {
    assert.equal(phase({ reported: { phase: "busy", at: T - PHASE_TTL_SEC - 1 }, scrapedTurn: true }), "busy");
  });
  t("P3 신선한 waiting 보고 · 화면 대기는 화면 turn 보다 위(사람이 답할 일을 먼저)", () => {
    assert.equal(phase({ reported: { phase: "waiting", at: T - 5 }, scrapedTurn: true }), "waiting");
    assert.equal(phase({ scrapedWaiting: true, scrapedTurn: true }), "waiting");
  });
  //  #6787 — 답을 고른 뒤. 다음 훅이 올 때까지 waiting 보고가 남는다(원준 2026-12-23).
  t("P9 ★ 신선한 waiting 보고 + 화면이 «답했다» → 보고를 버린다: 턴이 돌면 busy · 멈췄으면 idle", () => {
    assert.equal(phase({ reported: { phase: "waiting", at: T - 5 }, scrapedAnswered: true, scrapedTurn: true }), "busy");
    assert.equal(phase({ reported: { phase: "waiting", at: T - 5 }, scrapedAnswered: true }), "idle");
    assert.equal(phase({ reported: { phase: "waiting", at: T - 5 }, scrapedAnswered: true, scrapedStopped: true }), "idle", "거절해서 멈춘 턴");
  });
  t("P10 화면이 모르면(false · 안 줌) waiting 보고는 종전대로 이긴다 · answered 는 busy 보고를 건드리지 않는다", () => {
    assert.equal(phase({ reported: { phase: "waiting", at: T - 5 }, scrapedAnswered: false, scrapedTurn: true }), "waiting");
    assert.equal(phase({ reported: { phase: "busy", at: T - 5 }, scrapedAnswered: true }), "busy");
  });
  //  #3870 — 사람이 끊은 턴. Stop 훅이 안 떠 마지막 보고가 busy 로 남는다(원준 2026-10-05 «중단도 안 되는 것 같고 깜빡이는 불도 이상»).
  t("P5 ★ 신선한 busy 보고 + 화면 stopped → idle(끊긴 턴의 보고는 끝난 턴의 것이다)", () => {
    assert.equal(phase({ reported: { phase: "busy", at: T - 5 }, scrapedStopped: true }), "idle");
    assert.equal(phase({ reported: { phase: "busy", at: T - PHASE_TTL_SEC }, scrapedStopped: true }), "idle", "경계 — 만료 직전의 보고도");
  });
  t("P6 stopped 가 아니면(false · 안 줌) 신선한 busy 보고는 종전대로 busy", () => {
    assert.equal(phase({ reported: { phase: "busy", at: T - 5 }, scrapedStopped: false }), "busy");
    assert.equal(phase({ reported: { phase: "busy", at: T - 5 } }), "busy");
  });
  t("P7 stopped 여도 waiting 보고 · 스피너 · 화면 대기는 그대로 이긴다(끊은 뒤 실제로 벌어진 일)", () => {
    assert.equal(phase({ reported: { phase: "waiting", at: T - 5 }, scrapedStopped: true }), "waiting");
    assert.equal(phase({ reported: { phase: "busy", at: T - 5 }, spinning: true, scrapedStopped: true }), "busy");
    assert.equal(phase({ scrapedWaiting: true, scrapedStopped: true }), "waiting");
  });
  t("P8 보고가 없거나 idle 인데 stopped → idle(더할 것이 없다)", () => {
    assert.equal(phase({ scrapedStopped: true }), "idle");
    assert.equal(phase({ reported: { phase: "idle", at: T - 5 }, scrapedStopped: true }), "idle");
  });
  t("P4 화면이 turn 이 아니다(false)·안 줬다(undefined) → 종전 그대로 idle", () => {
    assert.equal(phase({ scrapedTurn: false }), "idle");
    assert.equal(phase({}), "idle");
  });
}

// ── #3870 무엇을 알려고 화면을 읽나(phase.screenReadPlan) ──
{
  const T = 1_700_000_000;
  const plan = (i: Partial<Parameters<typeof screenReadPlan>[0]>): string => screenReadPlan({ offline: false, spinning: false, reported: null, nowSec: T, ...i });
  t("Q1 보고 없음 · idle 보고 · 만료된 busy 보고 → full(종전 그대로)", () => {
    assert.equal(plan({}), "full");
    assert.equal(plan({ reported: { phase: "idle", at: T - 5 } }), "full");
    assert.equal(plan({ reported: { phase: "busy", at: T - PHASE_TTL_SEC - 1 } }), "full");
  });
  t("Q2 ★ 신선한 busy 보고(가라앉은 것) → stopped — 종전엔 안 읽어 끊은 세션이 10분을 «작업 중» 으로 섰다", () => {
    assert.equal(plan({ reported: { phase: "busy", at: T - 60 } }), "stopped");
    assert.equal(plan({ reported: { phase: "busy", at: T - PHASE_TTL_SEC } }), "stopped", "경계 — 만료 직전");
  });
  t("Q3 방금 온 busy 보고는 안 읽는다 — 정확히 STOPPED_SETTLE_SEC 에서 바뀐다(끊은 직후 시작된 새 턴을 끊긴 턴으로 읽지 않게)", () => {
    assert.equal(plan({ reported: { phase: "busy", at: T } }), "none");
    assert.equal(plan({ reported: { phase: "busy", at: T - STOPPED_SETTLE_SEC + 1 } }), "none");
    assert.equal(plan({ reported: { phase: "busy", at: T - STOPPED_SETTLE_SEC } }), "stopped");
  });
  t("Q5 ★ 신선한 waiting 보고 → answered(답했나를 읽는다) — 방금 온 보고는 안 읽고, 만료되면 full(#6787)", () => {
    assert.equal(plan({ reported: { phase: "waiting", at: T - 60 } }), "answered");
    assert.equal(plan({ reported: { phase: "waiting", at: T - WAITING_SETTLE_SEC } }), "answered");
    assert.equal(plan({ reported: { phase: "waiting", at: T - WAITING_SETTLE_SEC + 1 } }), "none", "codex 의 승인 훅은 창을 그리기 전에 뜬다");
    assert.equal(plan({ reported: { phase: "waiting", at: T - PHASE_TTL_SEC - 1 } }), "full");
  });
  t("Q4 꺼진 세션 · 스피너가 도는 세션 → none", () => {
    assert.equal(plan({ offline: true, reported: { phase: "waiting", at: T - 60 } }), "none");
    assert.equal(plan({ offline: true }), "none");
    assert.equal(plan({ offline: true, reported: { phase: "busy", at: T - 60 } }), "none");
    assert.equal(plan({ spinning: true, reported: { phase: "busy", at: T - 60 } }), "none");
    assert.equal(plan({ spinning: true }), "none");
  });
}

// ── #4588 턴 끝에 센 열린 백그라운드 작업(bg) — 화면의 «still running» 을 점에 실을지 ──
//  신고(원준님 2026-10-06): «이 세션 끝났는데도 계속 파란불 깜빡거려. 돌고있지도 않데» — box-wonjoon-jang-8923ed5b(맥미니, 2.1.289).
//  화면은 «✻ Cogitated for 11s · done 5:09 PM · 1 shell still running» · 푸터 «1 shell» 인데, 그 대화가 띄운 셸 3건 · 에이전트 4건은
//  전부 완료 알림을 받았다(대화 기록 대조). 같은 노드 c6f65b07 도 셸 6건 전부 완료 · 화면은 «1 shell still running».
t("B1 @box_state 세 번째 토큰 bg=<n> — idle 에만 읽고, 없으면 키가 없다(옛 값 무회귀)", () => {
  assert.deepEqual(parseReportedPhase("idle 1791274163 bg=0"), { phase: "idle", at: 1791274163, bg: 0 });
  assert.deepEqual(parseReportedPhase("idle 1791274163 bg=3"), { phase: "idle", at: 1791274163, bg: 3 });
  assert.deepEqual(parseReportedPhase("idle 1791274163"), { phase: "idle", at: 1791274163 }, "구 훅 보고 — bg 를 모른다");
  assert.deepEqual(parseReportedPhase("busy 1791274163 bg=0"), { phase: "busy", at: 1791274163 }, "도는 턴의 수는 안 읽는다");
  assert.deepEqual(parseReportedPhase("idle 1791274163 bg=x"), { phase: "idle", at: 1791274163 }, "형식이 틀리면 모른다");
  assert.deepEqual(parseReportedPhase("idle 1791274163 bg=-1"), { phase: "idle", at: 1791274163 });
  assert.equal(parseReportedPhase("idle x bg=0"), null, "시각이 깨지면 보고가 없다(종전 그대로)");
});
t("B2 formatReportedPhase — idle 에만 bg 를 붙이고, 쓸 수 없는 수는 버린다 · parse 와 왕복", () => {
  assert.equal(formatReportedPhase("idle", 100, 0), "idle 100 bg=0");
  assert.equal(formatReportedPhase("idle", 100, 2), "idle 100 bg=2");
  assert.equal(formatReportedPhase("idle", 100, null), "idle 100");
  assert.equal(formatReportedPhase("idle", 100, undefined), "idle 100");
  assert.equal(formatReportedPhase("busy", 100, 0), "busy 100");
  assert.equal(formatReportedPhase("waiting", 100, 1), "waiting 100");
  assert.equal(formatReportedPhase("idle", 100, 1.5), "idle 100");
  assert.equal(formatReportedPhase("idle", 100, 10000), "idle 100");
  assert.equal(formatReportedPhase("idle", 100, -1), "idle 100", "음수는 버린다(하한 경계)");
  for (const bg of [0, 1, 9999]) assert.deepEqual(parseReportedPhase(formatReportedPhase("idle", 100, bg)), { phase: "idle", at: 100, bg });
});
t("B3 backgroundHolds — 마지막 보고가 idle·bg=0 일 때만 화면의 background 를 끈다(만료와 무관)", () => {
  assert.equal(backgroundHolds(true, { phase: "idle", bg: 0 }), false, "신고 세션 — 기다릴 작업이 없다");
  assert.equal(backgroundHolds(true, { phase: "idle", bg: 1 }), true, "#4502 신고 세션 — 머지 대기 셸이 정말 남았다");
  assert.equal(backgroundHolds(true, { phase: "idle" }), true, "구 훅 · 못 셈 — 종전대로 화면");
  assert.equal(backgroundHolds(true, null), true, "보고 없음 — 종전대로 화면");
  assert.equal(backgroundHolds(true, { phase: "busy" }), true);
  assert.equal(backgroundHolds(true, { phase: "waiting" }), true);
  assert.equal(backgroundHolds(false, { phase: "idle", bg: 3 }), false, "화면이 말하지 않으면 켜지 않는다 — bg 는 끄기만 한다");
  assert.equal(backgroundHolds(false, null), false);
  //  끝에서 끝: 신고 세션의 화면 → 어댑터 run → 효과 → 점
  const run = claudeRun(lines(`⏺ 지금은 프로젝트 #4551을 완료 처리할지에 대한 답을 기다리는 상태입니다.
✻ Cogitated for 11s · done 5:09 PM · 1 shell still running
                                                                               ✔ Update installed · Restart to update
${RULE}
❯
${RULE}
  ⏵⏵ bypass permissions on · 1 shell · ← for agents · ↓ to manage`));
  assert.equal(run, "background", "화면은 여전히 background 로 읽힌다(어댑터는 바꾸지 않았다)");
  const screen = screenRunEffects(run, false);
  assert.equal(backgroundHolds(screen.background, parseReportedPhase("idle 1791274163 bg=0")), false);
  assert.equal(backgroundHolds(screen.background, parseReportedPhase("idle 1791274163")), true);
});

// ── 배선 — 판정이 목록 행(agentState·working·harnessWorking·lastActive)까지 간다 ──
//  collectSessions 는 tmux 를 직접 부르는 함수라 여기서 못 돌린다(가짜 tmux 없음). harness-reports-busy.test H8 과 같은 방식으로
//  **소스 자리를 못박는다** — 값이 만들어지고도 rows·SessionInfo 에 안 적혀 조용히 사라진 사고(#2439)가 이 자리였다.
t("W1 화면 판정이 대기 판정과 같은 캡처에서 나와 screenRunEffects 를 거쳐 목록 행의 다섯 자리에 실린다", () => {
  const here = new URL(".", import.meta.url).pathname.replace(/\/dist\//, "/src/");
  const src = readFileSync(`${here}sessions.ts`, "utf8");
  assert.match(src, /const v = await scrapePane\(r\.name, harnessIo\(r\.harness\), `\$\{r\.created\}:\$\{r\.harness\}`\);[\s\S]{0,260}if \(v\.run\) screenRuns\.set\(r\.name, v\.run\);/, "캡처 한 번에서 run 을 모은다");
  //  #3870 — 읽을 행은 screenReadPlan 이 고른다(busy 보고가 있는 행도 든다). 그 행에선 stopped 만 받고 대기 판정은 안 받는다(#853 오탐).
  assert.match(src, /plan: screenReadPlan\(\{ offline: r\.offline, spinning: r\.busy, reported: r\.reportedFresh, nowSec \}\) \}\)\)\.filter\(\(x\) => x\.plan !== "none"\)/, "읽을 행은 screenReadPlan 이 고른다");
  assert.match(src, /if \(plan === "stopped"\) \{ if \(v\.run === "stopped"\) screenRuns\.set\(r\.name, v\.run\); return; \}\s*if \(plan === "answered"\) \{ if \(!v\.answered\) return; answeredIds\.add\(r\.name\); \}\s*if \(v\.waiting\) waitingIds\.add\(r\.name\);/, "busy 보고 행에선 stopped 만 · waiting 보고 행에선 «답했다» 가 확실할 때만(#6787)");
  assert.match(src, /awaiting: appServer \? asPhase === "waiting" : !!\(\(r\.reportedFresh\?\.phase === "waiting" && !answered\) \|\| waitingIds\.has\(r\.name\)\)/, "#6787 확인 필요 — 답한 질문의 보고는 세지 않는다");
  assert.match(src, /scrapedAnswered: answered,/, "#6787 단계 판정에도 같은 답이 간다");
  assert.ok(!/const needScrape = rows\.filter\(/.test(src), "busy 보고 행을 통째로 빼던 옛 고르기가 남아 있지 않다");
  assert.match(src, /const screen = screenRunEffects\(screenRuns\.get\(r\.name\) \?\? null, appServer\);/, "행에 주는 것은 screenRunEffects 가 정한다");
  assert.match(src, /resolveAgentPhase\(\{[^}]*scrapedTurn: screen\.turn, scrapedStopped: screen\.stopped \}\)/, "단계 판정(agentState)엔 turn 과 stopped");
  assert.match(src, /working: appServer \? asPhase === "busy" : !!\(r\.busy \|\| r\.shellWorking \|\| \(r\.reportedFresh\?\.phase === "busy" && !screen\.stopped\) \|\| screen\.turn\)/, "working — turn 은 더하고, stopped 는 busy 보고만 누른다(스피너 · pane 추정은 그대로)");
  assert.match(src, /harnessWorking: appServer \? asPhase === "busy" : !!r\.harnessBusy && !\(screen\.stopped && !r\.busy\) \|\| screen\.turn,/, "하네스가 말하는 작업 중 — stopped 는 스피너 없는 보고만 누른다");
  assert.match(src, /\.\.\.\(backgroundHolds\(screen\.background, r\.reportedLast\) \? \{ background: true \} : \{\}\)/, "background 는 따로 실린다(사이드바 점) — 턴 끝에 센 열린 작업이 0 이면 빠진다(#4588)");
  assert.match(src, /reportedLast: offline \? null : parseReportedPhase\(p\.stateRaw\),/, "#4588 만료와 무관한 마지막 보고가 행까지 온다");
  assert.match(src, /if \(screen\.turn\) \{[^\n]*\n\s*r\.lastBusy = nowSec;/, "turn 만 마지막 작업 시각을 민다");
  const pushAt = src.indexOf("sessions.push({");
  assert.ok(pushAt > 0 && src.indexOf("if (screen.turn) {") < pushAt, "시각을 민 뒤에 행을 만든다(lastActive 에 실린다)");
  //  캡처 경로가 두 판정을 **readScreen 한 곳**에서 낸다(S1 의 «대화상자면 실행 상태 없음» 이 실제 경로에 걸린다).
  const phaseSrc = readFileSync(`${here}phase.ts`, "utf8");
  assert.match(phaseSrc, /createPaneReader\(\s*\(id\) => tmux\(\["capture-pane", "-t", id, "-p"\]\)/, "scrapePane → capture-pane");
  assert.match(phaseSrc, /result = readScreen\(await capture\(id\), io\);/, "한 번 읽고 대기와 실행을 함께 판정");
});
t("W2 노드 스냅샷 투영이 background 를 싣고, 끊긴 노드에선 접는다(working·awaiting 과 같은 라이브 신호 · #2533)", () => {
  const row = { id: "box-x", owner: "a", invites: [], agentState: "idle", attached: true, background: true } as unknown as Parameters<typeof projectNodeSession>[0];
  assert.equal(projectNodeSession(row, true, "a").background, true, "붙은 노드 — 그대로");
  assert.equal(projectNodeSession(row, false, "a").background, false, "끊긴 노드 — 얼어붙은 과거라 접는다");
});

console.log(`\n${pass} passed`);
