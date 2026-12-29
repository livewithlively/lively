// 단위 체크(node:assert) — '확인 필요'(waiting) pane 판정. 픽스처는 tmux capture-pane 실측(#853).
// 실행: npm run build && node dist/terminal/terminal-sessions.test.js
// ⚠ 런처를 실제로 실행하는 절(E1~E7)의 stdin 은 파이프가 아니라 **파일**로 준다 — 파이프로 주면
//  자식이 먼저 끝난 순간 부모의 write 가 EPIPE 가 되어 멀쩡한 런처가 빨간불이 되고, 그 한 줄이
//  머지 큐를 통째로 떨어뜨린다(#2613). 근거·실측은 아래 «세션 런처» 절 머리말.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync, openSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectAwaiting, modeEnvArgs, themeEnvArgs, normalizeTheme, harnessThemeArgv, harnessThemeEnvArgs, harnessFollowsTheme, harnessLiveThemeSteps, harnessLiveThemeSupported, canSeeSession, resolveAgentPhase, parseReportedPhase, isPhaseFresh, isActivityProgress, PHASE_TTL_SEC } from "./terminal-sessions.js";
// 배럴(terminal-sessions.ts)엔 새 심볼을 늘리지 않는다 — 그 파일의 재수출 집합은 #1313 R15 분할의 계약이다.
import { harnessLaunchArgv, harnessLoginArgv, harnessFailNotice, HARNESSES, RESUME_ID_RE } from "./catalog.js";
import { SHELL_CMDS, isAgentOffline } from "./phase.js";
import { harnessIo } from "./harness-io/adapter.js";   // #4135 — 하네스가 답하는 화면 판정  // E12 — 런처가 pane 포그라운드를 무엇으로 보이게 하는가(#1535)

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

// 입력창(모드 푸터 포함) — 다이얼로그가 없을 때 pane 하단에 늘 있는 것.
const INPUT_BOX = [
  "─".repeat(120),
  "❯ ",
  "─".repeat(120),
  "  ⏵⏵ auto mode on (shift+tab to cycle)",
].join("\n");

t("끝난 대화 + 하단 입력창 → 대기 아님", () => {
  assert.equal(detectAwaiting(["⏺ 답변입니다.", "", INPUT_BOX].join("\n")), false);
});

// #853 회귀: Claude Code 는 과거 사용자 메시지도 '❯ ' 로 그린다 → 번호목록을 보낸 세션의 전사에
// "❯ 1. …" 이 남아 승인 커서로 오인됐다(끝난 대화가 영구 '확인 필요' 빨강).
t("전사에 남은 사용자의 번호목록 메시지 → 대기 아님(#853 오탐)", () => {
  const pane = [
    "❯ 1. 최근에 위키를 열어보셨던 때에는 무엇을 하려고 들어가셨나요?",
    "",
    "  2. 노션에서는 늘 하는데 라이블리 위키에서는 안 되거나 훨씬 번거로운 것 2~3개만 꼽아주신다면?",
    "",
    "⏺ 비나용 2차 질문 세트입니다 — 확정하신 1차 5문항과 겹치지 않는 각도로 6문항입니다.",
    "",
    "✻ Baked for 2m 17s",
    INPUT_BOX,
  ].join("\n");
  assert.equal(detectAwaiting(pane), false);
});
// #4135 — codex 화면은 문구도 커서도 다르다(실측 2026-09-24, 0.153.4). 하네스가 답하면 그 답이 정본이다.
t("detectAwaiting — codex 대화상자 셋(훅 검토·업데이트·승인)은 하네스 판정으로 잡는다", () => {
  const hooks = [
    "  Hooks need review",
    "  21 hooks are new or changed.",
    "› 1. Review hooks",
    "  2. Trust all and continue",
    "  Press enter to confirm or esc to go back",
  ].join("\n");
  const approval = [
    "  Would you like to run the following command?",
    "  $ touch /tmp/x",
    "› 1. Yes, proceed (y)",
    "  Press enter to confirm or esc to cancel",
  ].join("\n");
  const ready = ["› Ask Codex to do anything", "  gpt-5.6-terra medium · ~/box/yoon"].join("\n");
  const screen = harnessIo("codex")!.screen!;
  //  종전 휴리스틱(claude·antigravity 문구)만으로는 훅 검토 화면을 못 잡았다 — 그래서 하네스 판정을 준다.
  assert.equal(detectAwaiting(hooks), false, "종전 판정은 이 화면을 놓친다(이 단언이 근거다)");
  assert.equal(detectAwaiting(hooks, screen), true);
  assert.equal(detectAwaiting(approval, screen), true);
  assert.equal(detectAwaiting(ready, screen), false);   // 입력칸이 떠 있으면 대기가 아니다
});

t("detectAwaiting — Antigravity 신뢰 대화상자('Do you trust'·'↑/↓ Navigate · enter Confirm')도 확인 필요다(실측 2026-08-18)", () => {
  const ag = [
    " Accessing workspace: /Users/lively/box/yoon/sessions/box-yoon-ca3037ee",
    " Do you trust the contents of this project?",
    " > Yes, I trust this folder",
    "   No, exit",
    " ↑/↓ Navigate · enter Confirm",
  ].join("\n");
  assert.equal(detectAwaiting(ag), true);
});

t("사용자가 입력창에 번호목록을 타이핑 중 → 대기 아님", () => {
  const pane = ["⏺ 네.", "─".repeat(120), "❯ 1. 첫째 2. 둘째", "─".repeat(120), "  ⏸ manual mode on · ? for shortcuts"].join("\n");
  assert.equal(detectAwaiting(pane), false);
});

// 실측: Write 툴 승인 다이얼로그. 문구가 "Do you want to proceed?" 가 아니라 툴별로 다르다.
t("승인 다이얼로그(파일 생성) → 대기", () => {
  const pane = [
    "❯ Create a file named hello.txt containing the word hi, in the current directory.",
    "",
    "⏺ Write(hello.txt)",
    "─".repeat(120),
    " Create file",
    " hello.txt",
    "╌".repeat(120),
    "  1 hi",
    "╌".repeat(120),
    " Do you want to create hello.txt?",
    " ❯ 1. Yes",
    "   2. Yes, allow all edits during this session (shift+tab)",
    "   3. No",
    "",
    " Esc to cancel · Tab to amend",
  ].join("\n");
  assert.equal(detectAwaiting(pane), true);
});

// 실측: AskUserQuestion 선택 메뉴.
t("질문 선택 메뉴 → 대기", () => {
  const pane = [
    "❯ Ask me which color I prefer.",
    " ☐ Color",
    "Which color do you prefer, red or blue?",
    "",
    "❯ 1. Red",
    "     Warm, bold, high-energy.",
    "  2. Blue",
    "     Cool, calm, steady.",
    "  3. Type something.",
    "  4. Chat about this",
    "",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ].join("\n");
  assert.equal(detectAwaiting(pane), true);
});

t("Bash 승인 다이얼로그(Do you want to proceed?) → 대기", () => {
  const pane = [
    "⏺ Bash(rm -rf build)",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. No, and tell Claude what to do differently (esc)",
    "",
    " Esc to cancel",
  ].join("\n");
  assert.equal(detectAwaiting(pane), true);
});

t("Codex Action required 화면 → 대기", () => {
  const pane = [
    " Action required",
    " Codex needs your decision before continuing.",
    " Press enter to continue",
  ].join("\n");
  assert.equal(detectAwaiting(pane), true);
});

t("빈 pane → 대기 아님", () => {
  assert.equal(detectAwaiting(""), false);
});

// ── 실행 모드(#1007+) 격리 pane env 인자 — 전이기 dual-env 계약(x-lively-mode 미전파 박스 안전, #1007 리뷰 지적) ──
t("modeEnvArgs: normal(플래그 없음) → env 인자 없음", () => {
  assert.deepEqual(modeEnvArgs({}), []);
  assert.deepEqual(modeEnvArgs({ readOnly: false, incognito: false }), []);
});
t("modeEnvArgs: readonly → LIVELY_MODE=readonly + 전이기 구 LIVELY_READONLY=1", () => {
  assert.deepEqual(modeEnvArgs({ readOnly: true }), ["-e", "LIVELY_MODE=readonly", "-e", "LIVELY_READONLY=1"]);
});
t("modeEnvArgs: incognito → LIVELY_MODE=incognito + 구 LIVELY_INCOGNITO=1 + LIVELY_OFF=1(훅 off)", () => {
  assert.deepEqual(modeEnvArgs({ incognito: true }), ["-e", "LIVELY_MODE=incognito", "-e", "LIVELY_INCOGNITO=1", "-e", "LIVELY_OFF=1"]);
});
t("modeEnvArgs: 둘 다면 incognito 가 이긴다(더 강한 격리)", () => {
  assert.deepEqual(modeEnvArgs({ readOnly: true, incognito: true }), ["-e", "LIVELY_MODE=incognito", "-e", "LIVELY_INCOGNITO=1", "-e", "LIVELY_OFF=1"]);
});

// ── 화면 테마(#1683) → pane env ─────────────────────────────────────────────
//  왜 표로 못박나: 이 값이 틀리면 증상이 **터미널 안에서만** 보인다 — 밝은 배경에 밝은 글자로 도는 하네스는
//  화면 스크린샷으로도 잘 안 드러나고, 재현하려면 테마를 바꿔 새 세션을 띄워야 한다. 판정은 순수 함수에 두고 여기서 고정한다.
t("themeEnvArgs: 미지정·모르는 값 → env 인자 없음(종전 동작 그대로)", () => {
  assert.deepEqual(themeEnvArgs(undefined), []);
  assert.deepEqual(themeEnvArgs(""), []);
  assert.deepEqual(themeEnvArgs("auto"), []);       // 'auto' 는 브라우저가 해석해서 보내야 한다(서버는 추측하지 않는다)
  assert.deepEqual(themeEnvArgs("DARKMODE"), []);
});
t("themeEnvArgs: dark → 밝은 글자 on 검정(COLORFGBG 15;0) + LIVELY_THEME", () => {
  assert.deepEqual(themeEnvArgs("dark"), ["-e", "COLORFGBG=15;0", "-e", "LIVELY_THEME=dark"]);
});
t("themeEnvArgs: light → 그 반대(0;15)", () => {
  assert.deepEqual(themeEnvArgs("light"), ["-e", "COLORFGBG=0;15", "-e", "LIVELY_THEME=light"]);
});
t("normalizeTheme: 대소문자·공백은 받아주고, 그 밖은 미지정으로 접는다", () => {
  assert.equal(normalizeTheme(" Dark "), "dark");
  assert.equal(normalizeTheme("LIGHT"), "light");
  assert.equal(normalizeTheme("system"), undefined);   // ★ 해석되지 않은 값은 서버가 받지 않는다
  assert.equal(normalizeTheme(null), undefined);
  assert.equal(normalizeTheme(123), undefined);
});

// ── 하네스별 테마 주입(#1683 후속) ─────────────────────────────────────────
//  왜 표로 못박나: 하네스마다 테마를 받는 방법이 다르고(플래그·env·없음), **틀려도 조용하다** —
//  잘못된 인자는 하네스가 무시하거나 즉사시키는데, 둘 다 "테마가 안 바뀐다"로만 보인다.
//  아래 값은 2026-08-20 이 박스의 설치본에서 실측해 정한 것이다(catalog.ts HARNESS_THEME 주석).
t("harnessThemeArgv: claude 는 --settings 로 JSON 을 실행 시점에 얹는다(설정 파일 불변)", () => {
  assert.deepEqual(harnessThemeArgv("claude", "dark"), ["--settings", '{"theme":"dark"}']);
  assert.deepEqual(harnessThemeArgv("claude", "light"), ["--settings", '{"theme":"light"}']);
});
t("harnessThemeArgv: codex 는 -c 로 tui.theme 을 덮는다 — 값이 dark/light 가 아니라 **테마 이름**", () => {
  assert.deepEqual(harnessThemeArgv("codex", "dark"), ["-c", "tui.theme=one-half-dark"]);
  assert.deepEqual(harnessThemeArgv("codex", "light"), ["-c", "tui.theme=one-half-light"]);
});
t("★ harnessThemeEnvArgs: codex 는 기본색 렌더링으로 입력칸이 실행 중 테마 전환을 따라간다", () => {
  for (const theme of ["dark", "light"]) {
    assert.deepEqual(harnessThemeEnvArgs("codex", theme), ["-e", "FORCE_COLOR=1"]);
    assert.deepEqual(harnessThemeEnvArgs("codex", theme, "win32"), ["-e", "FORCE_COLOR=1"]);
  }
});
t("harnessThemeEnvArgs: opencode 는 설정을 env 문자열로 받는다(tmux -e 쌍으로)", () => {
  for (const theme of ["dark", "light"] as const) {
    assert.deepEqual(harnessThemeEnvArgs("opencode", theme), ["-e", `OPENCODE_CONFIG_CONTENT={"theme":"${theme}"}`]);
    assert.deepEqual(harnessThemeEnvArgs("opencode", theme, "win32"), []);
  }
});
t("★ 실행 시점 주입 경로가 없는 하네스는 **아무것도 안 한다** — 전역 설정을 대신 고치지 않는다", () => {
  // antigravity: 테마는 있으나(colorScheme) 플래그·env 가 없다. 비격리 박스에선 그 파일이 구성원 공유라
  //  대신 고치면 남의 화면까지 바뀐다. grok: 테마 기능 자체가 없다.
  for (const h of ["antigravity", "grok", "shell", "모르는하네스"]) {
    for (const theme of ["dark", "light"] as const) {
      assert.deepEqual(harnessThemeArgv(h, theme), [], `${h} 는 argv 를 얹지 않아야 한다`);
      assert.deepEqual(harnessThemeEnvArgs(h, theme), [], `${h} 는 env 를 얹지 않아야 한다`);
    }
    assert.equal(harnessFollowsTheme(h), false);
  }
});
t("테마 미지정이면 어떤 하네스에도 아무것도 안 얹는다(종전 동작 = 무회귀)", () => {
  for (const h of ["claude", "codex", "opencode"]) {
    assert.equal(harnessFollowsTheme(h), true);           // 지원은 한다
    assert.deepEqual(harnessThemeArgv(h, undefined), []);  // 값이 없으면 안 얹는다
    assert.deepEqual(harnessThemeEnvArgs(h, "system"), []); // 'system' 은 해석된 값이 아니다
  }
});

// ── 실행 중 세션의 테마 전환(#1683 후속2) ───────────────────────────────────
//  이 시퀀스는 하네스 TUI 의 **메뉴 순서**에 기댄다 — 계약이 아니라 화면 조작이다. 그래서 표로 못박는 목적이
//  둘이다: ① 실측한 하네스만 들어있는지(미확인 하네스가 슬쩍 늘면 엉뚱한 테마로 바꾼다)
//         ② 지원 안 하는 하네스가 **빈 배열**을 주는지(호출부가 '지원 안 함'으로 사람에게 알릴 근거).
t("harnessLiveThemeSteps: claude 는 /theme ⏎ 뒤 번호로 고른다(2=다크 · 3=라이트, 실측)", () => {
  assert.deepEqual(harnessLiveThemeSteps("claude", "dark"), [
    { kind: "text", text: "/theme" }, { kind: "enter" }, { kind: "wait", ms: 1200 }, { kind: "text", text: "2" },
  ]);
  const light = harnessLiveThemeSteps("claude", "light");
  assert.equal(light[light.length - 1].kind, "text");
  assert.equal((light[light.length - 1] as any).text, "3");
});
t("★ 실측 안 된 하네스는 시퀀스를 주지 않는다 — 틀린 테마로 바꾸는 건 안 바꾸는 것보다 나쁘다", () => {
  // grok: /theme 이 순환식이라 지정 불가. codex: 구문강조 한정. opencode·antigravity: 미검증.
  for (const h of ["grok", "codex", "opencode", "antigravity", "shell", ""]) {
    assert.equal(harnessLiveThemeSupported(h), false, `${h} 는 아직 지원으로 표시되면 안 된다`);
    assert.deepEqual(harnessLiveThemeSteps(h, "dark"), []);
  }
});
t("테마 값이 해석 안 되면 지원 하네스도 빈 배열(서버는 추측하지 않는다)", () => {
  assert.equal(harnessLiveThemeSupported("claude"), true);
  assert.deepEqual(harnessLiveThemeSteps("claude", "system"), []);
  assert.deepEqual(harnessLiveThemeSteps("claude", undefined), []);
});

console.log(`\n${pass} passed`);

import path from "node:path";
import os from "node:os";
import { PROJECT_SHARED_BASE } from "../project/project-fs.js";

const ok2 = (cond: boolean, name: string): void => { if (!cond) { console.error("FAIL " + name); process.exitCode = 1; } else console.log("ok  " + name); };

// ── 가시성 술어(#1059) — 라이브·복원목록이 같은 규칙을 써야 한다 ────────────────────────
// 실측 사고(2026-07-28): 복원목록만 '내 것만' 이어서, F 회수로 tmux 에서 사라진 **남의 프로젝트 세션이 팀원
//  화면에서 통째로 없어졌다**(삭제된 줄 알았고 데이터는 그대로였다). 라이브일 때 보이던 게 회수되면 안 보이는
//  건 그 자체로 버그다 — 그래서 술어를 하나로 뽑고 여기서 고정한다.
{
  // 프로젝트 폴더 판정은 PROJECT_SHARED_BASE(TERMINAL_ROOT_SHARED || ~/workspace) 기준이라 환경에서 유도한다
  //  — 경로를 하드코딩하면 박스마다 base 가 달라(고객사 A=/srv/lively/shared, dev=~/.openclaw/...) 헛통과한다.
  const proj = path.join(PROJECT_SHARED_BASE, "project", "714", "repo");
  const priv = path.join(os.homedir(), "box", "work");
  //  ★ 2026-08-28 뒤집힘(#1876 D1, 장원준) — 종전 단언은 "프로젝트 폴더 세션은 남이어도 보인다(#452)" 였다.
  //   그 예외가 폐기됐다: 세션은 **소유자 + 명시 초대만**. 초대 창구는 세션 문패의 「공유」(#2116)다.
  ok2(!canSeeSession({ dir: proj, owner: "mike", invites: [] }, "haru"), "★프로젝트 폴더 세션도 초대 없으면 안 보인다(#1876 D1)");
  //  ⚠ 프로젝트 세션의 **초대자**는 #1291 공개범위까지 통과해야 한다 — 그래서 판정 재료(hidden)가 필요하고,
  //   없으면 닫는다(fail-closed). 운영 호출부는 언제나 넘긴다(sessions.ts:107·266). 소유자는 이 제약을 안 탄다.
  const noneHidden = { ids: new Set<number>(), folders: new Set<string>() };
  ok2(canSeeSession({ dir: proj, owner: "mike", invites: ["haru"] }, "haru", noneHidden), "프로젝트 세션도 초대하면 보인다");
  ok2(!canSeeSession({ dir: proj, owner: "mike", invites: ["haru"] }, "haru"), "★판정 재료가 없으면 초대자도 닫는다(fail-closed)");
  ok2(!canSeeSession({ dir: proj, owner: "mike", invites: ["haru"], projectId: 714 }, "haru",
    { ids: new Set([714]), folders: new Set<string>() }), "★감춰진 프로젝트면 초대받았어도 안 보인다(#1291)");
  ok2(canSeeSession({ dir: proj, owner: "mike", invites: [] }, "mike"), "프로젝트 세션은 소유자에게 보인다");
  ok2(!canSeeSession({ dir: priv, owner: "mike", invites: [] }, "haru"), "개인 세션은 남에게 안 보인다");
  ok2(canSeeSession({ dir: priv, owner: "mike", invites: [] }, "mike"), "개인 세션은 소유자에게 보인다");
  ok2(canSeeSession({ dir: priv, owner: "mike", invites: ["haru"] }, "haru"), "초대된 사람에게 보인다");
  ok2(!canSeeSession({ dir: proj, owner: "mike", invites: [] }, ""), "신원 미상은 아무것도 못 본다");
  ok2(!canSeeSession({ dir: null, owner: "mike", invites: null }, "haru"), "dir·invites 가 비어도 남의 것은 안 보인다");
}

// ── 실행 단계 판정(#1221) — 하네스 보고 vs 화면 스크래핑 **우선순위표** ──────────────────
// 왜 표를 테스트로 못박나: busy·waiting 은 지금까지 게이트웨이가 tmux 화면을 훔쳐본 결과였다(pane 제목의 브라유
//  스피너 · capture-pane 승인 패턴). 그래서 Claude Code UI 가 바뀌면 조용히 깨졌고(#853 오탐 이력), 5분 폴링
//  사이의 변화를 놓쳤고, 스피너를 안 그리는 코덱스는 영영 '작업 중'이 안 됐다. 이제 훅이 직접 알리지만 **두 출처가
//  공존**한다(보고 없는 구 세션·incognito 는 스크래핑에 남는다) — 어느 쪽이 이기는지가 곧 계약이다.
{
  const T = 1_700_000_000;                     // 기준 '지금'(epoch초)
  const rep = (phase: "busy" | "waiting" | "idle", ago = 0) => ({ phase, at: T - ago });
  const phase = (i: Partial<Parameters<typeof resolveAgentPhase>[0]>): string =>
    resolveAgentPhase({ reported: null, nowSec: T, spinning: false, scrapedWaiting: false, ...i });

  // 1·2) 신선한 waiting 보고가 **스피너보다 위**다 — 스피너는 글리프 추측이고 이건 하네스가 알린 이벤트다.
  ok2(phase({ reported: rep("waiting"), spinning: true }) === "waiting", "보고된 '확인 필요'가 스피너를 이긴다");
  ok2(phase({ reported: rep("waiting") }) === "waiting", "보고된 '확인 필요'(기본형)");
  // 3·4) 신선한 busy 보고가 스크래핑 대기 판정을 이긴다 — #853 류 오탐(전사에 남은 '❯ 1. …')이 턴 진행 중엔 무력화.
  ok2(phase({ reported: rep("busy"), scrapedWaiting: true }) === "busy", "보고된 '작업 중'이 화면 오탐을 덮는다(#853)");
  ok2(phase({ reported: rep("busy") }) === "busy", "보고된 '작업 중'(기본형)");
  // 5·6) 보고가 idle 인데 스피너가 돌면 스피너를 믿는다 — Stop 훅이 block 돼 턴이 이어진 경우를 구제한다.
  ok2(phase({ reported: rep("idle"), spinning: true }) === "busy", "idle 보고 + 스피너 → 작업 중(Stop 뒤 턴이 이어진 경우 구제)");
  ok2(phase({ reported: rep("idle") }) === "idle", "idle 보고 + 아무 관측 없음 → 대기 중");
  // 7·8·9) 보고가 없으면 **종전 그대로** — 훅이 아직 안 붙은 세션(구 세션·incognito)의 무회귀 보장.
  ok2(phase({ spinning: true }) === "busy", "보고 없음 → 스피너 폴백(무회귀)");
  ok2(phase({ scrapedWaiting: true }) === "waiting", "보고 없음 → capture-pane 폴백(무회귀)");
  ok2(phase({}) === "idle", "신호가 하나도 없으면 대기 중");
  // 10·11) 만료된 보고는 없는 것과 같다 — 훅은 데몬이 아니라 이벤트가 나야 도니, 오래된 보고를 계속 믿으면
  //    Stop 훅이 못 뜬 세션이 영원히 '작업 중'으로 굳는다(회수도 막히고 색도 틀린다).
  ok2(phase({ reported: rep("busy", PHASE_TTL_SEC + 1) }) === "idle", "TTL 지난 보고는 무시된다");
  ok2(phase({ reported: rep("busy", PHASE_TTL_SEC + 1), spinning: true }) === "busy", "만료돼도 스크래핑이 답을 이어받는다");

  // 경계값 — `>` 와 `>=` 의 오프바이원은 이 두 행이 없으면 영영 안 잡힌다.
  ok2(isPhaseFresh({ at: T - PHASE_TTL_SEC }, T) === true, "경계: 정확히 TTL 지난 보고는 아직 신선");
  ok2(isPhaseFresh({ at: T - PHASE_TTL_SEC - 1 }, T) === false, "경계: TTL+1초는 만료");
  // 미래 시각도 만료로 본다 — 노드(#869) 훅은 **멤버 PC 시계**로 찍혀, 스큐가 있으면 '영원히 신선한' 보고가 굳는다.
  ok2(isPhaseFresh({ at: T + 60 }, T) === true, "경계: 허용 스큐(+60초)까지는 신선");
  ok2(isPhaseFresh({ at: T + 61 }, T) === false, "경계: 그보다 미래로 찍힌 보고는 신뢰하지 않는다(노드 시계 스큐)");
  ok2(isPhaseFresh(null, T) === false, "보고 자체가 없으면 신선하지 않다");

  // 파싱 — 세션 메타는 **옛 세션엔 아예 없다.** 깨진 값은 언제나 '보고 없음'으로 안전 폴백해야 한다.
  ok2(parseReportedPhase("busy 1700000000")?.at === 1_700_000_000, "정상값 파싱(단계+시각)");
  ok2(parseReportedPhase("") === null, "빈 값(옛 세션) → 보고 없음");
  ok2(parseReportedPhase("busy") === null, "시각 없음 → 보고 없음");
  ok2(parseReportedPhase("running 1700000000") === null, "모르는 단계 → 보고 없음");
  ok2(parseReportedPhase("busy abc") === null, "시각이 숫자가 아님 → 보고 없음");
  ok2(parseReportedPhase("busy 0") === null, "시각이 0 → 보고 없음");
}

// ── 활동 시각을 언제 올리나(#1221) ─────────────────────────────────────────────────
// lastActive 는 회수(idle TTL)와 '작업 완료(안 본 채 끝난 작업)' 배지가 **함께** 보는 값이다. 하트비트까지
//  활동으로 세면 며칠 방치된 세션이 영원히 '방금 작업함'이 되어 둘 다 무의미해지고, 반대로 전이를 안 세면
//  턴이 끝난 시각을 놓쳐 '작업 완료' 가 안 뜬다.
{
  ok2(isActivityProgress("busy", "busy") === true, "작업중 반복도 진행이다(지금 돌고 있다)");
  ok2(isActivityProgress("busy", "idle") === true, "대기→작업 = 턴 시작");
  ok2(isActivityProgress("idle", "busy") === true, "작업→대기 = **방금 턴이 끝난 시각**('작업 완료' 배지의 근거)");
  ok2(isActivityProgress("idle", "idle") === false, "대기 하트비트는 활동이 아니다");
  ok2(isActivityProgress("waiting", "busy") === true, "작업→확인필요 = 전이");
  ok2(isActivityProgress("waiting", "waiting") === false, "확인필요 하트비트는 활동이 아니다");
  ok2(isActivityProgress(undefined, null) === true, "단계 없는 구 훅의 활동 보고는 종전대로 올린다");
  ok2(isActivityProgress("idle", null) === true, "첫 보고는 전이로 본다");
}

// ── 세션 런처 / 로그인 세션(#1516) ────────────────────────────────────────────────
// 사양: 하네스가 죽어도 세션은 살아야 하고, 사람은 무엇을 할지 알아야 한다.
//  이 계약은 **문자열 모양이 아니라 실행 결과**로만 증명된다(그 셸 스크립트가 정말 그렇게 도는가) →
//  런처 argv 를 실제로 실행한다. 폴백 셸(`exec … -il`)이 살아 있으면 stdin 으로 준 명령이 실행되므로,
//  'SHELL_ALIVE' 의 유무가 곧 **세션이 살아남았는가**의 관측이다(문구가 아니라 부작용으로 단언).
//  회귀 시나리오: codex 는 인증 만료 시 stderr 한 줄 뒤 exit 1 로 즉사한다 → 종전엔 pane 이 사라져 tmux
//   세션이 통째로 닫혔고 사용자는 에러를 읽을 기회조차 없었다(상민님 신고 2026-08-04 · 실측 재현).
{
  // ── ★ stdin 은 파이프가 아니라 **진짜 파일**로 준다 (#2613) ───────────────────────────────
  //  계기(실측 2026-09-03, merge_group run 33721421618): 이 파일 한 줄로 머지 큐가 통째로 떨어져
  //   재큐됐다(≈5분 + 사람 개입). FAIL 은 `[배선] 런처가 실제로 실행됐다 — 런처를 실행하지 못했다(EPIPE)`
  //   인데, **바로 다음 세 단언**(HARNESS_BYE 있음 · SHELL_ALIVE 없음 · 실패 안내 없음)은 전부 통과했다.
  //   즉 런처는 제대로 돌았고(exit 0 · stdout 온전) 실패한 것은 **우리가 준 stdin 의 write** 였다.
  //  원인: E1 은 하네스도 런처도 stdin 을 **한 글자도 안 읽고** 끝나는 유일한 갈래다. 자식이 먼저 끝나면
  //   파이프의 읽는 쪽이 사라져 부모의 write 가 EPIPE 가 되고, `spawnSync` 는 그걸 status·stdout 이
  //   멀쩡한 채로 `result.error` 에 올린다(재현: 4MB 입력 + 자식이 `exec 0<&-` → error=EPIPE·status=0).
  //  실측 재현·검증(node:22-slim · /bin/sh=dash · --cpus=2 · E1 모양 400회 × 8병렬 = 3200회):
  //     파이프 stdin → EPIPE 110회(3.4%) · 파일 stdin → 0회. 두 방식의 출력은 리눅스에서 바이트까지 같다.
  //  ⚠ 왜 «재시도 감싸기» 가 아니라 파일인가: 재시도는 확률만 낮춘다. 게다가 이 절의 관측('SHELL_ALIVE 가
  //   안 나온다')은 **입력이 실제로 전달됐다**는 전제 위에서만 뜻이 있어, EPIPE 로 입력이 안 간 시도는
  //   통과해도 아무것도 안 본 vacuous 통과다. 파일에는 '읽는 쪽'이 없으니 경합이 **원리적으로** 사라진다
  //   (프로젝트 지시의 «파이프 수명 보장»). 폴백 셸(`exec … -il`)은 파일 stdin 도 종전처럼 읽고 EOF 에 끝난다.
  //  ⚠ 입력 자체를 없애는 건 답이 아니다 — ALIVE 는 폴백 셸이 떴는지 보는 **탐침**이라, 안 주면 E1 의
  //   `!/SHELL_ALIVE/` 가 영원히 참인 vacuous 단언이 된다.
  const stdinDir = mkdtempSync(join(tmpdir(), "lively-2613-"));
  process.on("exit", () => rmSync(stdinDir, { recursive: true, force: true }));
  let stdinSeq = 0;
  const stdinFile = (text: string): string => {
    const f = join(stdinDir, `stdin-${stdinSeq++}`);
    writeFileSync(f, text);
    return f;
  };

  // pane 이 실제로 보게 되는 것 = stdout + stderr(같은 tty 로 섞인다). 둘 다 합쳐 돌려준다.
  const runLaunch = (argv: string[], stdin = "", opts: { noShell?: boolean } = {}): string => {
    // ⚠ 'SHELL 없음'은 **빈 문자열**로 재현한다. env 에서 지우면(unset) 재현이 안 된다 — macOS 의 /bin/sh(bash)는
    //  SHELL 이 unset 이면 passwd 의 로그인 셸로 **스스로 채워** 폴백 경로를 타지 않는다(실측: unset 인데 $SHELL=/bin/zsh).
    //  그러면 이 시나리오는 통과하면서 아무것도 안 보는 vacuous 테스트가 된다(mutation 으로 실제 확인함).
    //  빈 문자열은 어느 셸에서도 유지되고 `${SHELL:-…}` 폴백을 실제로 발동시킨다(dash 처럼 안 채워주는 셸의 대역).
    const env: Record<string, string | undefined> = { ...process.env, SHELL: opts.noShell ? "" : "/bin/sh", ENV: "" };
    // ★ **포크 실패는 런처 결함이 아니다.** 이 헬퍼는 진짜 프로세스를 띄우는데, CI 러너가 붐비면
    //  `spawnSync` 가 EAGAIN/ENOMEM 으로 **포크 자체를 못 한다**. 그걸 그대로 아래 [배선] 단언에 흘리면
    //  멀쩡한 런처가 "실행 안 됐다"로 빨간불이 된다 — 실측 2026-08-26: 같은 커밋이 두 번 실패하고
    //  세 번째에 통과했다(러너 queued 12 → 0). 원인은 제품이 아니라 그 순간의 자원이었다.
    //  그래서 **일시적 포크 실패만** 짧게 물러났다 다시 시도한다. 다른 실패(ENOENT 등)는 그대로 올린다 —
    //  그건 진짜 결함이고, 여기서 삼키면 이 파일이 무엇도 안 보는 테스트가 된다.
    const TRANSIENT = new Set(["EAGAIN", "ENOMEM"]);
    // ⚠ 시도마다 fd 를 **새로 연다** — 읽힌 만큼 파일 오프셋이 앞으로 가므로, 같은 fd 를 재시도에 물려주면
    //  두 번째 시도의 폴백 셸은 EOF 부터 읽어 탐침을 한 줄도 실행하지 않는다(= 조용한 vacuous 통과).
    const once = () => {
      const fd = openSync(stdinFile(stdin), "r");
      try {
        return spawnSync(argv[0], argv.slice(1), { stdio: [fd, "pipe", "pipe"], encoding: "utf8", env: env as NodeJS.ProcessEnv });
      } finally { closeSync(fd); }
    };
    let r = once();
    for (let i = 0; i < 4 && r.error && TRANSIENT.has(String((r.error as NodeJS.ErrnoException).code ?? "")); i++) {
      // 동기 백오프 — 이 테스트는 동기 흐름이라 await 를 못 쓴다. **바쁜 대기는 쓰지 않는다**:
      //  CPU 가 모자라 포크가 실패한 그 순간에 CPU 를 태우면 상황을 더 나쁘게 만든다.
      //  Atomics.wait 는 스레드를 실제로 재운다 — 러너가 숨 돌릴 틈을 준다.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * (i + 1));
      r = once();
    }
    // [배선] 관측 장치가 죽어 있으면 아래 단언은 통과하면서 아무것도 안 본다(vacuous).
    //  ⚠ 실패 문구에 **이유**를 싣는다. 종전엔 "런처가 실제로 실행됐다"만 남아서, 포크가 안 된 것인지
    //   런처가 깨진 것인지 로그만 보고는 구분할 수 없었다(그 구분이 없어 플레이크를 제품 결함으로 쫓았다).
    //  ⚠ EPIPE 는 이제 이 자리에 올 수 없다 — stdin 이 파이프가 아니라 파일이라 '읽는 쪽이 닫혔다'가
    //   성립하지 않는다(위 절 머리말의 #2613 실측). 그래서 EPIPE 갈래를 따로 두지 않는다: 만에 하나
    //   다시 보인다면 그건 배관 전제가 깨졌다는 뜻이라 **빨간불이 맞다**.
    const code = r.error ? String((r.error as NodeJS.ErrnoException).code ?? "") : "";
    const why = r.error
      // 두 갈래를 **문구에서** 가른다: 재시도까지 했는데 못 띄운 자원 문제 vs 진짜 실행 실패(없는 파일 등).
      //  이 구분이 없으면 로그만 보고는 플레이크인지 결함인지 알 수 없고, 그러면 결국 제품을 뒤지게 된다.
      ? TRANSIENT.has(code)
        ? `재시도했는데도 프로세스를 못 띄웠다(${code}) — 러너 자원 문제다`
        : `런처를 실행하지 못했다(${code || r.error.message})`
      : r.status === null
        ? `신호로 죽었다(${r.signal ?? "?"})`
        : "";
    ok2(!why, `[배선] 런처가 실제로 실행됐다${why ? ` — ${why}` : ""}`);
    return (r.stdout || "") + (r.stderr || "");
  };
  const ALIVE = "echo SHELL_ALIVE\n";   // 폴백 셸이 살아 있을 때만 실행된다

  // E1 — 정상 종료(사용자 /exit): 종전대로 세션이 끝나야 한다. 여기서 셸을 남기면 '사용자가 끝낸 세션'이
  //  안 끝나 #1059(restorable·회수) 설계가 통째로 어긋난다.
  {
    const out = runLaunch(harnessLaunchArgv("codex", ["sh", "-c", "echo HARNESS_BYE; exit 0"]), ALIVE);
    ok2(/HARNESS_BYE/.test(out), "E1 정상 종료: 하네스 출력은 그대로 남는다");
    ok2(!/SHELL_ALIVE/.test(out), "E1 정상 종료(exit 0)는 종전대로 세션을 끝낸다(셸 폴백 없음)");
    ok2(!/codex logout/.test(out), "E1 정상 종료엔 실패 안내를 찍지 않는다");
  }
  // E2 — 비정상 종료(= 인증 만료로 즉사한 codex): 세션이 살아남고, 원문 에러와 조치 안내가 함께 남는다.
  {
    const out = runLaunch(harnessLaunchArgv("codex", ["sh", "-c", "echo HARNESS_ERR >&2; exit 1"]), ALIVE);
    ok2(/SHELL_ALIVE/.test(out), "E2 비정상 종료(exit≠0): **세션이 살아남는다**(셸이 자리를 이어받음)");
    ok2(/HARNESS_ERR/.test(out), "E2 하네스가 stderr 로 남긴 원문 에러가 화면에 보존된다");
    ok2(/codex logout && codex login --device-auth/.test(out), "E2 비개발자가 그대로 붙여넣을 로그인 한 줄을 준다");
  }
  // E3 — 127(명령 없음)은 **전용 안내**를 받는다(#1541): "다시 시작하세요"는 같은 실패를 반복시키는 안내다.
  //  원인은 대개 좁은 PATH(GUI 가 재시작한 노드) — 터미널에서 노드 재시작 한 줄을 처방한다.
  {
    const out = runLaunch(harnessLaunchArgv("codex", ["sh", "-c", "exit 127"]), ALIVE);
    ok2(/SHELL_ALIVE/.test(out), "E3 다른 실패 코드(127)도 세션을 살린다(코드 값에 무관)");
    ok2(/PATH 에서 찾지 못했습니다/.test(out), "E3 127 은 '실행 파일을 못 찾았다' 안내다(죽었다는 안내가 아니라)");
    ok2(/lively node stop && lively node --daemon/.test(out), "E3 처방 한 줄(노드 재시작)이 그대로 붙여넣을 수 있게 나온다");
    ok2(!/예기치 않게 종료/.test(out), "E3 127 에 일반 실패 안내를 겹쳐 찍지 않는다");
  }
  // E3b — 일반 실패(exit 1)에는 127 안내가 새지 않는다(갈래 분리 확인).
  {
    const out = runLaunch(harnessLaunchArgv("claude", ["sh", "-c", "exit 1"]), ALIVE);
    ok2(!/PATH 에서 찾지 못했습니다/.test(out), "E3b 일반 실패에 not-found 안내가 새지 않는다");
    ok2(/예기치 않게 종료/.test(out), "E3b 일반 실패 안내는 그대로");
  }
  // E4 — 새로 도입한 헬퍼의 **빈 입력**: POSIX 셸 세션은 감쌀 하네스가 없다.
  ok2(harnessLaunchArgv("shell", [], "linux").length === 0, "E4 POSIX 셸 세션(빈 cmd)은 감싸지 않는다");
  ok2(harnessLaunchArgv("shell", [], "darwin").length === 0, "E4 darwin 도 동일");

  // ── E4c ★ Windows pane 셸은 실행 가능한 cmd.exe를 직접 쓴다(#3982) ────────────
  //  실측(hammurabi): `-- powershell ...` 직접 실행은 CreateProcessW access denied. 명령 없는 pane도
  //  psmux가 존재만 확인한 PowerShell을 먼저 골라 즉시 죽었다. 실행 정책의 영향을 받지 않는 cmd.exe를 명시한다.
  {
    const sh = harnessLaunchArgv("shell", [], "win32");
    ok2(sh.join(" ") === "cmd.exe /K", `E4c Windows 셸 세션은 cmd.exe를 직접 쓴다: ${JSON.stringify(sh)}`);

    // 하네스 세션은 감싸지 않는다 — 감싸려면 하네스 argv 를 PowerShell 문자열에 이어붙여야 하고
    //  그게 catalog.ts 가 막는 인젝션 경계다(E4b 와 같은 규칙).
    const h = harnessLaunchArgv("claude", ["claude", "--model", "opus"], "win32");
    ok2(h.join(" ") === "claude --model opus", `E4c 하네스 세션엔 프렐류드를 끼우지 않는다: ${h.join(" ")}`);
    ok2(!h.includes("-EncodedCommand"), "E4c ★ 하네스 argv 가 PowerShell 스크립트에 섞이지 않는다");

    // 엣지: 새로 도입한 분기에 cmd 가 아예 없을 때(null/undefined) 크래시하지 않는다.
    ok2(harnessLaunchArgv("shell", null as unknown as string[], "win32").join(" ") === "cmd.exe /K", "E4c cmd=null 도 Windows 셸 세션으로 취급");
    ok2(harnessLaunchArgv("shell", undefined as unknown as string[], "linux").length === 0, "E4c POSIX cmd=undefined 는 빈 argv");
    // 경계: 빈 문자열 한 개는 length>0 이므로 하네스 취급(프렐류드로 갈아치우지 않는다).
    ok2(harnessLaunchArgv("shell", [""], "win32").length === 1, "E4c cmd=[''] 는 하네스 취급(길이 1 유지)");
  }
  // E4b ★ Windows(psmux 노드)는 감싸지 않는다 (#1541 실측) — 이 런처는 POSIX 셸 스크립트인데 pane 셸이
  //  PowerShell 이라 그대로 파싱돼(`'[' 뒤에 형식 이름이 없습니다`) 하네스가 시작조차 못 하고 세션이 즉사했다.
  //  Windows 분기는 mac/linux CI 에서 한 번도 실행되지 않으므로(#1510 §5) 계약을 여기서 못박는다.
  {
    const win = harnessLaunchArgv("claude", ["claude", "--model", "opus"], "win32");
    ok2(win.join(" ") === "claude --model opus", "E4b Windows 는 하네스를 직접 띄운다(sh 래퍼 없음)");
    ok2(!win.includes("sh") && !win.some((a) => a.includes('[ "$rc"')), "E4b Windows argv 에 POSIX 스크립트가 섞이지 않는다");
    // POSIX 는 종전 그대로 감싼다(#1516 사후회복 유지) — 회귀 방지.
    const posix = harnessLaunchArgv("claude", ["claude"], "linux");
    ok2(posix[0] === "sh" && posix[1] === "-c" && posix[2].includes('[ "$rc" -eq 0 ]'), "E4b POSIX 는 종전대로 런처로 감싼다");
  }
  // E5 — 인젝션: 하네스·플래그는 위치인자로만 들어가 셸이 값을 해석하지 않는다.
  {
    const out = runLaunch(harnessLaunchArgv("codex", ["echo", "$(echo PWNED)"]));
    ok2(/\$\(echo PWNED\)/.test(out), "E5 하네스 argv 의 명령치환이 실행되지 않고 값 그대로 전달된다");
  }
  // E6 — 여러 줄·유니코드 박스문자 안내가 깨지지 않고 그대로 나온다(pane 에서 사람이 읽는 형태).
  {
    const out = runLaunch(harnessLaunchArgv("codex", ["sh", "-c", "exit 1"]));
    const notice = harnessFailNotice("codex");
    ok2(out.includes(notice), "E6 안내가 여러 줄·박스문자 그대로 온전히 출력된다");
    ok2(notice.split("\n").length >= 5, "E6 안내는 한 줄짜리가 아니다(따라 할 절차가 있다)");
  }
  // E7 — **SHELL 이 비어 있는 환경**(격리 경로의 sudo 는 env_reset 으로 env 를 턴다). 새로 기댄 변수의 부재 엣지 —
  //  여기서 폴백이 없으면 '세션을 살리는' 수정이 정작 격리 박스(리눅스 고객 설치)에서만 조용히 안 먹는다.
  {
    const out = runLaunch(harnessLaunchArgv("codex", ["sh", "-c", "exit 1"]), ALIVE, { noShell: true });
    ok2(/SHELL_ALIVE/.test(out), "E7 SHELL 이 비어 있어도 폴백 셸이 떠서 세션이 살아남는다");
  }
  // E11 — 모르는 하네스도 빈 안내를 주지 않는다(장래에 하네스가 늘어도 사용자는 조치를 안다).
  ok2(harnessFailNotice("codex").includes("device-auth"), "E11a codex 안내는 device-auth 를 지목한다");
  // E11b — 재실측(2026-08-26, claude 2.1.246 `claude auth --help`): login·logout·status 가 **셸 서브커맨드로** 생겼다.
  //  종전 안내(TUI 를 띄운 뒤 슬래시 `/login`)는 #1516 당시엔 사실이었지만 지금은 한 단계가 공짜로 붙는 낡은 길이다.
  //  안내가 주는 것은 «사람이 그대로 치는 한 줄» 이어야 한다(E11d 와 같은 교리).
  ok2(harnessFailNotice("claude").includes("claude auth login"), "E11b claude 안내는 셸 한 줄(claude auth login)을 준다");
  ok2(harnessFailNotice("gemini").includes("gemini"), "E11c 모르는 하네스도 그 이름으로 재실행 안내를 준다");
  // E11d~ (#1695) — 안내에 적히는 명령은 **사용자가 그대로 치는 문자열**이다. 라벨도 내부 식별자도 아닌
  //  실행 파일이어야 한다: antigravity 의 명령은 `agy` 라, 종전 폴백('그 이름으로 재실행')을 그대로 두면
  //  하네스가 죽은 뒤 안내대로 쳤는데 command not found 로 **두 번** 막힌다.
  //  ⚠ 명령 줄은 4칸 들여쓰기 한 줄이다 — 그 형태로 봐야 '문구 어딘가에 단어가 있다'와 구분된다.
  const cmdLines = (notice: string): string[] =>
    notice.split("\n").filter((l) => /^ {4}\S/.test(l)).map((l) => l.trim());
  {
    const n = harnessFailNotice("antigravity");
    ok2(cmdLines(n).includes("agy"), "E11d antigravity 안내가 주는 명령은 실행 파일(agy)");
    ok2(!cmdLines(n).includes("antigravity"), "E11e 내부 식별자를 명령으로 주지 않는다(command not found)");
    ok2(n.includes("Antigravity"), "E11f 무엇이 죽었는지는 사람이 읽는 이름으로 알린다");
    ok2(/주소|코드/.test(n), "E11g agy 는 로그인 명령이 없어 하네스가 띄우는 절차를 대신 안내한다");
  }
  ok2(cmdLines(harnessFailNotice("opencode")).some((c) => c.startsWith("opencode auth login")),
    "E11h opencode 안내는 제공자 로그인 명령을 지목한다");
  ok2(cmdLines(harnessFailNotice("codex")).some((c) => c.includes("codex login --device-auth")),
    "E11i codex 는 종전대로 로그인 한 줄이 먼저다(무회귀)");
  // 새로 도입한 '로그인 힌트' 필드가 **없는** 하네스 — 꼬리에 빈 줄·빈 항목이 붙으면 안 된다.
  //  (필드를 도입하면 '그 필드가 빈 경우'라는 엣지가 새로 생긴다.)
  {
    const n = harnessFailNotice("shell");
    ok2(!/\n\n─+$/.test(n) && !/\n\n\n/.test(n), "E11j 힌트 없는 하네스는 안내 꼬리에 빈 줄이 안 붙는다");
    // ⚠ '빈 명령 줄이 없다'만 단언하면 vacuous 다 — 빈 줄은 cmdLines 필터에 애초에 안 잡혀 항상 통과한다(실측).
    //  실행 파일이 비어도 **무언가 칠 것**을 줘야 한다는 쪽으로 단언한다.
    ok2(cmdLines(n).includes("shell") && !/^ {4}\s*$/m.test(n),
      "E11k 실행 파일이 빈 하네스는 빈 명령 줄 대신 그 이름으로 안내한다");
  }
  // E20 (#6053, 2026-12-21 원준님 실측) — **이어 열기로 띄운 판**이 곧바로 죽는 원인은 둘이다: 로그인 만료, 그리고 «그 대화의 기록이
  //  이 세션이 읽는 폴더에 없음»(codex: No saved session found). 종전 안내는 후자에도 «로그인이 만료됐을 때 가장 흔합니다» 라고만 해서
  //  사람이 멀쩡한 로그인을 지우고 다시 했다. 이어 열기였으면 둘을 구분하는 법과 «새 대화로 시작» 명령을 **먼저** 준다.
  {
    const plain = harnessFailNotice("codex");
    const resumed = harnessFailNotice("codex", { resumed: true });
    ok2(cmdLines(plain).length === 1 && cmdLines(plain)[0]!.includes("codex login --device-auth") && !/No saved session found/.test(plain),
      "E20a 이어 열기가 아니면 종전 안내 그대로 — 명령은 로그인 한 줄뿐");
    ok2(harnessFailNotice("codex", { resumed: false }) === plain, "E20b resumed:false 는 인자 없는 호출과 같다");
    ok2(/No saved session found/.test(resumed), "E20c 이어 열기였으면 «대화를 못 찾음» 을 알아볼 영문 문구를 짚는다");
    ok2(cmdLines(resumed)[0] === "codex", "E20d 이어 열기였으면 새 대화로 시작하는 명령(codex)이 먼저다");
    ok2(cmdLines(resumed).some((c) => c.includes("codex login --device-auth")), "E20e 로그인 한 줄도 그대로 남는다(로그인 만료일 수도 있다)");
    ok2(!/\n\n\n/.test(resumed), "E20f 안내에 빈 줄이 겹치지 않는다");
    // 런처에 실리는 안내 — 이어 열기 인자 수(resumeArgc)가 있을 때만 구분 안내다. 인자 자리는 ["sh","-c",<런처>,"lively-launch",<안내>,…].
    const at = (opts?: { stopRule?: boolean; resumeArgc?: number }): string => harnessLaunchArgv("codex", ["sh", "-c", "exit 1"], "linux", opts)[4]!;
    ok2(at({ resumeArgc: 2 }) === resumed, "E20g 이어 열기로 띄운 판의 런처는 구분 안내를 싣는다");
    ok2(at({ resumeArgc: 0 }) === plain && at({}) === plain && at() === plain, "E20h 이어 열기가 아니면(0 · 없음) 종전 안내");
    ok2(at({ stopRule: true, resumeArgc: 2 }) === plain, "E20i 하네스 종료 규칙 런처는 종전 안내 — 그 런처는 대화를 못 찾으면 새 대화로 다시 띄운다");
    // 실제로 죽였을 때 화면에 나오는 것
    const out = runLaunch(harnessLaunchArgv("codex", ["sh", "-c", "exit 1"], undefined, { resumeArgc: 2 }));
    ok2(out.includes(resumed), "E20j 이어 열기 판이 죽으면 구분 안내가 화면에 그대로 나온다");
  }
  // E21 (#6999, 2026-12-28 상민님 실측) — **중앙의 로그인을 빌려 쓰는 자리**(내 컴퓨터의 격리 실행). 종전 안내대로 거기서 로그아웃하고 다시 로그인하면
  //  중앙의 로그인까지 무효가 됐다. 지금은 거두지 않지만 거기서 풀 일이 아닌 것은 같다 — codex 는 세션 화면이, Claude 는 [가져오기]가 다시 로그인하는 자리다.
  {
    const lent = harnessFailNotice("codex", { lent: true }), own = harnessFailNotice("codex"), claude = harnessFailNotice("claude", { lent: true });
    ok2(!/codex (logout|login)/.test(lent) && !/claude auth/.test(claude), "E21a 빌려 쓰는 자리에서는 로그아웃 · 로그인 명령을 주지 않는다");
    //  [AI 계정]의 [계정 바꾸기]는 자료 정리용 로그인을 따로 해 둔 사람에게는 그것만 바꾼다(web/v2/ai-account-pane mineRow) — 누구에게나 중앙의 로그인을 바꾸는 자리를 말한다.
    ok2(["[가져오기]", "[중앙 컴퓨터]", "Claude를 누르세요", "[계정 변경]"].every((w) => claude.includes(w)) && !claude.includes("[계정 바꾸기]"), "E21b Claude 는 중앙 컴퓨터에 다시 로그인하는 자리를 말한다");
    ok2(JSON.stringify([cmdLines(lent), cmdLines(claude)]) === '[["codex"],["claude"]]', "E21c 그대로 칠 한 줄은 다시 시작하는 명령뿐이다");
    ok2([lent, own].every((x) => x.includes("Failed to load cloud config bundle")), "E21d 로그인 이야기로 보이지 않는 영문 원문도 로그인 문제일 수 있다고 짚는다");
    ok2(cmdLines(harnessFailNotice("codex", { lent: true, resumed: true })).join() === "codex,codex" && !/\n\n\n/.test(lent + own + claude), "E21e 이어 열기였으면 대화를 못 찾은 갈래도 그대로 있다 · 빈 줄이 겹치지 않는다");
    ok2(harnessFailNotice("opencode", { lent: true }) === harnessFailNotice("opencode") && harnessFailNotice("codex", { lent: false }) === own, "E21f 빌려주지 않는 AI 와 빌리지 않은 자리는 그대로다");
    ok2([{}, { stopRule: true }].every((o) => harnessLaunchArgv("codex", ["codex"], "linux", { ...o, lent: true })[4] === lent), "E21g 두 런처 모두 그 안내를 싣는다");
    const src = (p: string): string => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
    ok2(/"title": "가져오기"/.test(src("apps/builtin/connect/lively-app.json")) && /name: '중앙 컴퓨터'/.test(src("apps/builtin/connect/ui/device-ai.ts")) && /button\('계정 변경'/.test(src("apps/builtin/connect/ui/account-drawer.ts"))
      && /claude: 'Claude'/.test(src("web/lib/ai-logos.ts")) && /text: '내 컴퓨터의 로그인'/.test(src("web/v2/ai-account-pane.ts")), "E21h 안내가 부르는 이름은 화면에 보이는 이름이다");
    const at = (x: string, w: string): number => x.indexOf(w);
    ok2([lent, own].every((x) => at(x, "세션 화면 위쪽") > 0) && at(own, "세션 화면 위쪽") < at(own, "codex login"), "E21i codex 는 세션 화면에서 로그인하는 것이 첫 번째 할 일이고 명령은 그다음이다");
  }
  // E22 (#6999, 2026-12-29 상민님 실측 — «대화가 초기화됐다») — 이어 열던 대화가 있으면 다시 여는 명령은 **그 대화**를 연다. 실행 파일만 치게 하면
  //  새 대화가 열리고, 그것이 이 세션의 대화로 적혀 하던 대화가 화면에서 사라진다.
  {
    const id = "01a2b401-1111-7222-8333-444455556666", last = (n: string): string | undefined => cmdLines(n).at(-1);
    ok2([{}, { lent: true }, { lent: true, resumed: true }].every((o) => last(harnessFailNotice("codex", { ...o, resume: id })) === `codex resume ${id}`), "E22a codex 의 마지막 명령은 하던 대화를 여는 것이다");
    ok2(cmdLines(harnessFailNotice("claude", { resume: id })).join() === `claude --resume ${id}`, "E22b 다른 하네스도 다시 시작하는 명령이 그 대화를 연다");
    ok2([undefined, "", "a; rm -rf ~", "$(id)", "-x"].every((bad) => harnessFailNotice("codex", { resume: bad }) === harnessFailNotice("codex")), "E22c 번호가 없거나 번호 모양이 아니면 싣지 않는다");
    ok2([{}, { stopRule: true }].every((o) => cmdLines(harnessLaunchArgv("codex", ["codex", "resume", id], "linux", { ...o, resumeArgc: 2, resume: id })[4]!).at(-1) === `codex resume ${id}`), "E22d 두 런처 모두 그 명령을 싣는다");
    //  그 대화의 기록이 이 컴퓨터에 없어서 죽은 것이면 같은 명령은 또 죽는다. 새 대화로 시작하는 길을 늘 함께 준다.
    const anew = (n: string, bin: string): number => n.split(`대화를 찾지 못했다는 메시지가 나왔으면  ${bin}  만 입력하세요. 새 대화로 시작합니다.`).length - 1;
    ok2(HARNESSES.filter((h) => h.resumeArgv && h.bin).every((h) => anew(harnessFailNotice(h.key, { resume: id }), h.bin) === 1 && anew(harnessFailNotice(h.key), h.bin) === 0), "E22f 하던 대화를 여는 명령을 주는 안내는 그 대화가 없을 때 할 일도 말한다");
    const both = harnessFailNotice("codex", { resume: id, resumed: true }); ok2(anew(both, "codex") === 0 && /No saved session found/.test(both) && cmdLines(both)[0] === "codex", "E22g 못 찾은 갈래를 이미 적은 안내에는 두 번 적지 않는다");
    ok2(/harnessLaunchArgv\(harness\.key, cmd, process\.platform, \{[^}]*resume: input\.resume, lent: !!process\.env\.LIVELY_GUEST_MEMBER/.test(readFileSync(new URL("../../src/terminal/sessions.ts", import.meta.url), "utf8")), "E22e 배선 — 세션을 만들 때 대화 번호와 격리 실행인지를 넘긴다");
  }

  // E13 (#1695) — 웹 세션 카탈로그: **배선이 끝난 하네스로 세션을 만들 수 있는가.**
  //  #1519(opencode)·#1689(antigravity) 로 훅·MCP·자산은 다 붙었는데 이 표에만 없어서, 웹에서는 그 하네스로
  //  세션을 여는 것 자체가 불가능했다(선택지에 없으면 서버 검증이 400 을 낸다).
  {
    const keys = HARNESSES.map((h) => h.key);
    ok2(keys.includes("opencode") && keys.includes("antigravity"), "E13a 배선된 4하네스가 모두 세션 선택지에 있다");
    const agy = HARNESSES.find((h) => h.key === "antigravity");
    const codex = HARNESSES.find((h) => h.key === "codex");
    ok2(agy?.bin === "agy", "E13b antigravity 의 실행 파일은 agy(key 로 spawn 하면 ENOENT)");
    ok2(agy?.autoApproveFlag === "--dangerously-skip-permissions", "E13c 자동승인은 그 하네스가 실제로 받는 플래그");
    ok2(codex?.autoApproveFlag === "--dangerously-bypass-approvals-and-sandbox", "E13c-b Codex 자동승인은 현재 CLI가 인식하는 완전 권한 플래그");
    ok2((agy?.flags.find((f) => f.name === "--effort")?.choices || []).join(",") === ",low,medium,high",
      "E13d agy 의 추론강도는 3단계 — 다른 하네스의 목록을 복사해 두면 고른 값이 거부된다");
    ok2(HARNESSES.find((h) => h.key === "opencode")?.autoApproveFlag === "--auto", "E13e opencode 자동승인은 --auto");
    //  #5058 오토모드 — 승인을 하네스가 스스로 검토하되 샌드박스는 남는 자리(리브 세션이 쓴다). 실측: claude --help · codex-cli 0.164.0 --help.
    ok2((HARNESSES.find((h) => h.key === "claude")?.autoModeArgv || []).join(" ") === "--permission-mode auto", "E13g Claude 오토모드는 --permission-mode auto");
    ok2((codex?.autoModeArgv || []).join(" ") === "--approve-for-me", "E13h Codex 오토모드는 --approve-for-me(샌드박스 workspace-write 유지)");
    //  #5321 확인 후 실행도 argv 로 못 박는다 — 기기 설정(~/.claude defaultMode=auto · ~/.codex approvals_reviewer)이 화면의 선택을 이기지 않게.
    ok2((HARNESSES.find((h) => h.key === "claude")?.askModeArgv || []).join(" ") === "--permission-mode manual", "E13j Claude 확인 후 실행은 --permission-mode manual");
    ok2((codex?.askModeArgv || []).join(" ") === '-c approvals_reviewer="user"', "E13k Codex 확인 후 실행은 승인 검토자를 사람으로");
    ok2(HARNESSES.every((h) => !h.askModeArgv || !!h.autoModeArgv), "E13l 확인 후 실행을 못 박는 하네스는 오토모드도 말한다(세 칸이 짝으로 선다)");
    ok2(HARNESSES.every((h) => h.key === "shell" || !!h.bin), "E13f 셸 말고는 실행 파일이 반드시 있다");
    // 어느 하네스든 '하네스 기본'을 고를 수 있어야 낡은 모델 문자열에 사용자가 묶이지 않는다.
    const modelFlags = HARNESSES.flatMap((h) => h.flags.filter((f) => f.name === "--model"));
    ok2(modelFlags.length > 0 && modelFlags.filter((f) => f.type !== "text").every((f) => (f.choices || [])[0] === ""),
      "E13g 모델 목록의 첫 옵션은 언제나 '하네스 기본'(빈 값)");
  }
  ok2(harnessLoginArgv("antigravity") === null, "E13h agy 는 로그인 서브커맨드가 없어 로그인 전용 세션을 만들지 않는다");
  ok2(harnessLoginArgv("opencode") === null, "E13i opencode 로그인은 대화형 제공자 선택이라 무인 한 줄이 아니다");

  // E14 (#1711) — **이어서 열기가 그 대화를 실제로 이어받는가.** 종전엔 이 주입이 sessions.ts 에서
  //  `harness.key === "claude"` 로 잠겨 있어, 다른 하네스는 복원해도 늘 새 대화로 시작했다(상민님 신고).
  //  수단은 하네스마다 다르고 **위치도 다르다**(codex 는 플래그가 아니라 서브커맨드).
  {
    const r = (k: string, id?: string): string[] => HARNESSES.find((h) => h.key === k)?.resumeArgv?.(id) ?? [];
    ok2(r("claude", "u1").join(" ") === "--resume u1", "E14a claude 는 --resume <id>");
    ok2(r("claude").join(" ") === "--resume", "E14b id 를 모르면 피커(인자 없는 --resume)");
    ok2(r("codex", "s1")[0] === "resume", "E14c codex 는 서브커맨드 — bin 바로 뒤 첫 자리여야 한다(플래그가 아니다)");
    ok2(r("codex").join(" ") === "resume --last", "E14d codex 피커는 대화형이라 무인 복원엔 --last");
    ok2(r("opencode", "ses_1").join(" ") === "--session ses_1", "E14e opencode 는 --session <id>");
    ok2(r("antigravity", "c1").join(" ") === "--conversation c1", "E14f antigravity 는 --conversation <id>");
    ok2(r("antigravity").join(" ") === "--continue", "E14g id 를 모르면 가장 최근 대화");
    ok2(r("shell", "x").length === 0 && r("shell").length === 0, "E14h 셸은 이어받을 대화가 없다 — 아무 인자도 만들지 않는다");
    // 새 하네스가 조용히 빠지지 않게 — 빠지면 그 하네스만 '이어서 열기'가 새 대화로 열린다(발견이 어렵다).
    ok2(HARNESSES.filter((h) => h.bin).every((h) => typeof h.resumeArgv === "function"),
      "E14i 실행 파일이 있는 하네스는 모두 이어받기 수단을 가진다");
    // id 형식은 하네스마다 다르다 — 하나라도 막히면 그 하네스는 정밀 복원이 통째로 400 이 된다.
    ok2(RESUME_ID_RE.test("ses_8f3a_bc"), "E14j opencode 형 id(밑줄)가 형식 검증을 통과한다");
    ok2(RESUME_ID_RE.test("0199b1a2-1f3e-7c44-9c2a-3b0f5d6e7a8b"), "E14k UUID 형 id 가 통과한다");
    ok2(!RESUME_ID_RE.test("../etc/passwd") && !RESUME_ID_RE.test("a b") && !RESUME_ID_RE.test(""),
      "E14l 경로·공백·빈값은 막는다");
  }

  // ⚠ 소켓 경로는 짧아야 한다(unix sun_path ≈104바이트). macOS 의 tmpdir() 은 /var/folders/… 라 길어서 실패한다.
  const E12_SOCK = `/tmp/lv-e12-${process.pid}.sock`;
  // E12 를 실 tmux 로 돌려도 되는가 — 되면 null, 안 되면 건너뛰는 이유(사람 말). 게으른 인자(version·probe)는
  //  **플랫폼 판정을 통과한 뒤에만** 호출된다 — 윈도우에선 tmux(=psmux)를 한 번도 spawn 하지 않는다(실 mux 에 부작용 0:
  //  실측에선 테스트가 돈 뒤 `__warm__` 보조 서버 프로세스까지 남아 있었다).
  //  · version: `tmux -V` 가 0 으로 끝났으면 그 출력, 아니면 null(tmux 없음)
  //  · probe:   전용 소켓으로 `list-sessions` 가 0 으로 끝났으면 그 출력, 아니면 null(= "no server running" — 격리된 새 소켓의 정상 응답)
  //  · fgSeen: 대조군 — 런처 없이 가장 단순한 꼴(`sh -c 'set -m; sleep …; exit'`)로 띄운 자식을 tmux 가 **무엇으로** 보나(관측값).
  //     이것조차 셸로 보이면 런처가 아니라 **커널**이 터미널의 전면 프로세스 그룹을 tmux 에 안 보여 주는 것이다 — gVisor
  //     (중앙 박스 세션 컨테이너)는 set -m 으로 자식이 제 그룹을 갖는데도 tpgid 를 0 으로 보고한다(#5029 실측). 그 자리에선
  //     E12 의 관측 자체가 성립하지 않는다(중앙 박스의 실제 세션은 box-spawn 컨테이너 너머라 이 판정에 기대지도 않는다).
  //     ⚠ 셸 이름을 **봤을 때만** 건너뛴다 — 빈 값(tmux 가 안 떴다 · 죽었다)까지 커널 탓으로 돌리면 런처 회귀 시험(#1535)이
  //      엉뚱한 이유를 달고 꺼진다. 그땐 E12 를 그대로 돌려 빨간불로 드러낸다.
  function e12SkipReason(platform: NodeJS.Platform, version: () => string | null, probe: () => string | null, fgSeen: () => string): string | null {
    if (platform === "win32") return "윈도우 — 네이티브 mux(psmux)는 -S 소켓 격리가 없어 kill-server 가 PC 의 모든 세션을 죽인다";
    const v = version();
    if (v === null) return "tmux 없음(최소 컨테이너)";
    if (/psmux/i.test(v)) return "psmux — -S 소켓 격리를 무시한다(kill-server = 전 세션 종료)";
    const seen = probe();
    if (seen !== null && seen.trim() !== "") return "전용 소켓에서 이미 세션이 보인다 — 소켓 격리가 안 되는 mux 라 kill-server 를 칠 수 없다";
    const seenFg = fgSeen();
    if (SHELL_CMDS.has(seenFg)) return `이 커널은 터미널의 전면 프로세스 그룹을 tmux 에 보여 주지 않는다(대조군 set -m 자식이 '${seenFg}' 로 보인다 — gVisor)`;
    return null;
  }
  // 판정 픽스처 — 이 표가 틀리면 아래 실행이 개발자 PC 의 세션을 죽인다. 실행 여부와 무관하게 늘 검사한다.
  {
    let spawned = 0;
    const V_TMUX = "tmux 3.4";
    const V_PSMUX = "tmux 3.3.7\npsmux 3.3.7 (05cc5d4 2026-07-20)";   // 실측(hammurabi)
    const FG = () => "sleep";
    ok2(e12SkipReason("win32", () => { spawned++; return V_PSMUX; }, () => { spawned++; return "box-yoon-1: 1 windows"; }, () => { spawned++; return "sleep"; }) !== null, "E12g 윈도우는 무조건 건너뛴다");
    ok2(spawned === 0, "E12g 윈도우 판정은 tmux 를 spawn 하지 않는다(실 mux 에 부작용 0)");
    ok2(e12SkipReason("linux", () => null, () => null, FG) !== null, "E12g tmux 가 없으면 건너뛴다");
    ok2(e12SkipReason("darwin", () => V_PSMUX, () => null, FG) !== null, "E12g -V 가 psmux 를 밝히면 플랫폼과 무관하게 건너뛴다");
    let fgAsked = 0;
    ok2(e12SkipReason("linux", () => V_TMUX, () => "box-yoon-1: 1 windows (created …)", () => { fgAsked++; return "sleep"; }) !== null, "E12g 전용 소켓 ls 에 실 세션이 보이면 격리 실패 — 건너뛴다");
    ok2(fgAsked === 0, "E12g 격리가 안 되는 mux 에선 대조군 세션도 띄우지 않는다");
    ok2(e12SkipReason("linux", () => V_TMUX, () => null, FG) === null, "E12g 진짜 tmux + 새 소켓('no server running') 이면 돈다");
    ok2(e12SkipReason("linux", () => V_TMUX, () => "", FG) === null, "E12g 전용 소켓이 비어 있으면(0 세션) 돈다");
    ok2(e12SkipReason("linux", () => V_TMUX, () => null, () => "sh") !== null, "E12g 대조군 set -m 자식도 셸로 보이면(gVisor) 건너뛴다 — 런처 탓이 아니다");
    ok2(e12SkipReason("linux", () => V_TMUX, () => null, () => "") === null, "E12g 대조군을 못 봤으면(tmux 가 안 떴다) 건너뛰지 않는다 — 커널 탓으로 돌려 런처 시험을 끄지 않는다");
  }
  // E12 — 런처의 **부작용**: pane 의 foreground 프로세스가 무엇으로 보이는가 (#1535).
  //  래퍼를 씌운다는 건 pane 에 프로세스를 하나 더 만든다는 뜻이다. job control 이 없으면 그 래퍼
  //  (`sh` — macOS 실체는 bash)가 tty 의 foreground pgrp 리더로 눌러앉아, 하네스가 도는 중에도 tmux 의
  //  `#{pane_current_command}` 가 **`bash`** 로 나온다. 그 한 값이 두 판정의 유일한 입력이라 둘 다 뒤집힌다:
  //   · stale 마우스 게이팅(#1302) — 살아있는 앱의 마우스를 끄고(alt-screen 휠이 화살표 키로 폴백 =
  //     2026-08-05 상민님 신고 증상) pane tty 에 DECRST 를 써서 tmux 의 진실까지 파괴
  //   · isAgentOffline — 살아있는 하네스를 '종료됨'으로 표시
  //  둘 다 **웹 UI 에서만** 보이는 증상이라 서버 테스트로는 안 잡힌다 → 계약을 여기서 tmux 로 직접 고정한다.
  //  (문자열 검사로는 못 한다. `set -m` 이 든 스크립트를 확인해봐야 그게 정말 pgrp 을 옮겼는지는 tmux 만 안다.)
  //  ⚠⚠ 이 블록은 **실 tmux 에 kill-server 를 친다.** 그래서 전용 소켓(-S)으로 격리하는데, 그 격리가 성립하는지를
  //   실행 전에 반드시 확인한다 — 2026-08-18 실측(hammurabi, Windows 노드): psmux 는 `tmux -V` 에 "tmux 3.3.7" 로 답해
  //   종전 haveTmux 게이트를 통과했고 `-S <sock>` 은 **무시**한다(전용 소켓 ls 가 실 세션을 그대로 나열). 그 상태의
  //   kill-server 는 psmux 문서 그대로 "Kill all sessions and the server" — 테스트를 돌린 세션 자신을 포함해 그 PC 의
  //   라이블리 세션 5개가 한 번에 죽었고, 웹은 그 세션들을 "세션을 찾을 수 없어요"로 보였다. 판정은 순수 함수
  //   (e12SkipReason)로 떼어 픽스처로 고정하고, 실행 직전에 실측값으로 한 번 더 판정한다. 윈도우는 아무것도 spawn
  //   하지 않고 건너뛴다.
  {
    const skip = e12SkipReason(process.platform, () => {
      const v = spawnSync("tmux", ["-V"], { encoding: "utf8" });
      return v.status === 0 ? (v.stdout || "") + (v.stderr || "") : null;
    }, () => {
      const probe = spawnSync("tmux", ["-S", E12_SOCK, "list-sessions"], { encoding: "utf8" });
      return probe.status === 0 ? (probe.stdout || "") : null;
    }, () => {
      //  끝에 명령을 하나 더 둬야 sh 가 sleep 을 exec 로 바꿔치지 않고 자식으로 띄운다(그래야 전면이 옮겨 가는지를 본다).
      const t = (...a: string[]): string => (spawnSync("tmux", ["-S", E12_SOCK, ...a], { encoding: "utf8" }).stdout || "").trim();
      let seen = "";
      try {
        t("new-session", "-d", "-s", "e12ctl", "-x", "80", "-y", "24", "sh", "-c", "set -m; sleep 30; exit $?");
        for (let i = 0; i < 50 && seen !== "sleep"; i++) {
          seen = t("display-message", "-p", "-t", "e12ctl", "#{pane_current_command}");
          if (seen !== "sleep") spawnSync("sleep", ["0.1"]);
        }
        return seen;
      } finally { t("kill-server"); }
    });
    if (skip) console.log(`skip E12 (${skip})`);
    else {
      const sock = E12_SOCK;
      const tmux = (...a: string[]): string =>
        (spawnSync("tmux", ["-S", sock, ...a], { encoding: "utf8" }).stdout || "").trim();
      // pane 기동을 기다린다(최대 ~3s) — done(cmd) 이 참이 되면 즉시 반환. 고정 sleep 은 느리거나 불안정하다.
      const paneCmd = (sess: string, done: (c: string) => boolean): string => {
        let c = "";
        for (let i = 0; i < 30; i++) {
          c = tmux("display-message", "-p", "-t", sess, "#{pane_current_command}");
          if (done(c)) break;
          spawnSync("sleep", ["0.1"]);
        }
        return c;
      };
      try {
        tmux("kill-server");
        // 하네스 대역 = `sleep`(셸이 아닌 이름이면 무엇이든 된다). 실제 하네스는 부르지 않는다 — 설치·인증에 기대지 않게.
        tmux("new-session", "-d", "-s", "e12a", "-x", "80", "-y", "24", ...harnessLaunchArgv("claude", ["sleep", "120"]));
        const alive = paneCmd("e12a", (c) => c === "sleep");
        ok2(alive === "sleep", `E12a 하네스가 도는 동안 tmux 의 foreground 는 하네스여야 한다(실측 '${alive}')`);
        ok2(!SHELL_CMDS.has(alive), `E12b 그게 셸로 보이면 마우스 게이팅·offline 판정이 동시에 뒤집힌다(실측 '${alive}')`);
        ok2(!isAgentOffline("claude", alive), "E12c 살아있는 하네스를 '종료됨'으로 판정하지 않는다");
        // 반대 축 — 하네스가 죽으면 폴백 셸이 foreground 를 되찾아 '종료됨'·'stale 마우스'가 **그때** 참이 된다.
        //  (이게 없으면 E12a~c 는 "게이팅을 통째로 무력화하라"는 요구로 오독될 수 있다.)
        tmux("new-session", "-d", "-s", "e12d", "-x", "80", "-y", "24", ...harnessLaunchArgv("claude", ["sh", "-c", "exit 1"]));
        const dead = paneCmd("e12d", (c) => SHELL_CMDS.has(c));
        ok2(isAgentOffline("claude", dead), `E12d 하네스가 죽은 뒤엔 셸이 foreground → '종료됨'이 참이 된다(실측 '${dead}')`);
      } finally { tmux("kill-server"); }
    }
  }

  // ── 로그인 세션 — 만료 자격으로는 하네스가 즉사해 로그인 화면조차 못 뜨던 데드락을 끊는다 ──
  //  ⚠ 단언을 **부작용(스텁이 기록한 호출 argv)** 으로 한다. 종전 판은 `argv.join(" ").includes("codex logout")`
  //   처럼 **구현 문자열을 그대로** 요구했는데, 그건 계약이 아니라 구현의 사본이다 — 「바이너리를 인자로 넘긴다」
  //   같은 무해한 리팩터에 거짓 실패하면서, 정작 «그 명령이 실제로 불렸나» 는 하나도 보증하지 않았다.
  //   (같은 교훈: ai-login-run 의 D3 단언이 pgrep 이라는 구현 문자열을 요구해 결함을 계약으로 고정했다.)
  for (const [key, bin] of [["codex", "codex"], ["grok", "grok"]] as const) {
    const argv = harnessLoginArgv(key);
    ok2(!!argv && argv[0] === "sh", `E8a ${key} 로그인은 셸에서 명령을 돌린다(하네스 TUI 아님)`);
    //  ⚠ 여기서 멈추지 않으면 아래가 null 을 건드려 **파일 전체가 중단**되고, 그러면 뒤에 있는 테스트들이
    //   «돌지도 않았는데 조용한» 상태가 된다(실패가 실패를 가린다). 그 행만 실패로 남기고 넘어간다.
    if (!argv) continue;
    // 그 하네스 바이너리를 스텁으로 가려 **실제 로그인 없이** 무엇이 어떤 인자로 불렸는지 관측한다.
    const stub = mkdtempSync(join(tmpdir(), "lively-1516-"));
    const callLog = join(stub, "calls.txt");
    writeFileSync(join(stub, bin), `#!/bin/sh\necho "$@" >> ${JSON.stringify(callLog)}\nexit 0\n`, { mode: 0o755 });
    const r = spawnSync(argv[0], argv.slice(1), {
      input: ALIVE, encoding: "utf8",
      env: { ...process.env, SHELL: "/bin/sh", ENV: "", PATH: `${stub}:${process.env.PATH ?? ""}` },
    });
    const calls = existsSync(callLog) ? readFileSync(callLog, "utf8").split("\n").map((l) => l.trim()).filter(Boolean) : [];
    rmSync(stub, { recursive: true, force: true });
    //  ⓪ 배선 — 스텁이 실제로 불렸나. 이게 없으면 아래 단언들은 «아무것도 안 불렸다» 를 통과시킨다(vacuous).
    ok2(calls.length === 2, `E8w ${key} — 스텁이 실제로 두 번 불렸다(관측 장치가 살아 있다, 실제 ${calls.length}회)`);
    ok2(calls[0] === "logout", `E8b ${key} 는 만료 자격을 먼저 지운다(실제 호출: ${calls[0] ?? "없음"})`);
    ok2(calls[1] === "login --device-auth",
      `E8c ${key} 는 원격에서도 되는 주소+코드 방식으로 로그인한다(실제 호출: ${calls[1] ?? "없음"})`);
    ok2(/SHELL_ALIVE/.test((r.stdout || "") + (r.stderr || "")), `E8d ${key} — 로그인 절차가 끝나면 셸로 남아 그 자리에서 바로 쓸 수 있다`);
  }
  ok2(harnessLoginArgv("claude") === null, "E9 claude 는 /login 이 TUI 안이라 자동화 불가 → 종전 경로 유지");
  ok2(harnessLoginArgv("nope") === null, "E10 모르는 하네스는 로그인 명령을 만들지 않는다");
}

// ── 행이 세션 표식을 **끝까지** 나른다 (#2439 · #4135) ────────────────────────
//  collectSessions 의 `rows.push` · `sessions.push` 는 필드를 하나씩 골라 담는다 — 한 자리만 빠져도 배달이 «표식 없음» 으로 읽어
//   멀쩡한 codex 세션을 없앤 대화 모드 세션으로 오인한다(legacy-chat-session.ts). 그래서 다섯 자리를 한 줄로 묶어 둔다.
t("세션 표식(@box_runtime)이 tmux 옵션에서 최종 행까지 이어진다", () => {
  const here = new URL(".", import.meta.url).pathname.replace(/\/dist\//, "/src/");
  const src = readFileSync(join(here, "sessions.ts"), "utf8");
  assert.match(readFileSync(join(here, "tmux-exec.ts"), "utf8"), /#\{@box_runtime\}/, "LIST_FMT 가 그 옵션을 읽는다");
  assert.match(src, /runtimeRaw, \.\.\.labelParts/, "구조분해가 라벨 앞에서 받는다");
  assert.match(src, /runtimeRaw: runtimeRaw \|\| ""/, "중간 객체가 원시값을 올린다");
  assert.match(src, /runtimeRaw: p\.runtimeRaw/, "rows.push 가 담는다");
  assert.match(src, /\.\.\.\(r\.runtimeRaw \? \{ runtimeRaw: r\.runtimeRaw \} : \{\}\)/, "최종 행이 담는다");
  assert.match(readFileSync(join(here, "session-meta-heal.ts"), "utf8"), /"@box_runtime", v\.runtime/, "표식 목록이 그 옵션을 박는다");
  assert.match(src, /sessionMetaCmds\(id, \{[\s\S]*?runtime: stampForNew\(harness\.key\)/, "생성이 새 세션의 표식을 남긴다");
});

// ── codex 시작 «Update available» 창을 **세션 만들 때** 없앤다 (#4135 후속, 실측 2026-09-26) ──────
//  ⚠ 이 배선이 빠지면 증상이 조용하다: 세션은 뜨고, 목록은 정상이고, 사람만 «codex 를 직접 쳐야 실행된다» 를 본다
//   (그 창에 Enter 가 들어가면 `npm install -g` 가 EACCES 로 실패해 codex 가 그 자리에서 끝난다 — 라이브 캡처).
//   그래서 «폴더 신뢰 옆에서, 훅 신뢰보다 먼저» 라는 자리까지 함께 못박는다.
t("[#4135] 세션 생성이 codex 업데이트 검사를 끈다(폴더 신뢰와 같은 seam · 훅 신뢰보다 먼저)", () => {
  const here = new URL(".", import.meta.url).pathname.replace(/\/dist\//, "/src/");
  const src = readFileSync(join(here, "sessions.ts"), "utf8");
  assert.match(src, /await ensureCodexUpdateCheckOff\(io, configFile\);/, "★ 그 세션이 실제로 쓸 설정 파일에 심는다");
  const off = src.indexOf("await ensureCodexUpdateCheckOff(");
  const hooks = src.indexOf("await ensureCodexHooksTrusted(");
  assert.ok(off > 0 && hooks > off, "업데이트 검사 끄기가 훅 신뢰(app-server 를 띄운다)보다 먼저다");
  //  두 번째 겹 — 그 창이 이미 떠 있으면 Escape 로 닫는다(Enter 는 codex 를 죽인다).
  const fp = readFileSync(join(here, "session-first-prompt.ts"), "utf8");
  assert.match(fp, /Update now\|Skip until next version/, "판정은 번호 선택지 줄로만 한다(배너 문안이 아니다)");
  assert.match(fp, /sendKeyToSession\(id, "Escape"\)/, "★ 닫는 키는 Escape 다");
});
