// 서버가 대신 여는 세션(리브)의 모델·추론강도 = 새 세션 화면의 기본(#4970). 설계: 지식 onboarding-single-flow-connect-in-own-ai-4970 §16 · 엣지 표 = 아래 C·D 행.
//  종전: 리브 세션은 flags 가 비어 그 AI 계정의 CLI 기본으로 떴다 — 무엇으로 도는지 라이블리가 말할 수 없었다.
//  실행: npm run build && node dist/terminal/session-flag-defaults.test.js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AUTOMATION_DEFAULTS, HARNESSES, livDistillCommands, livDistillRaise, livSessionFlags, sessionFlagDefaults, type Harness } from "./catalog.js";
import { newestModel } from "../node/model-line.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };
/** 그 컴퓨터의 codex 가 아는 것에서 고른 이름(second-turn-sweep 이 exactModel 로 준다). */
const now = (m: string): string => newestModel(m, ["gpt-6.2-sol", "gpt-6-sol", "gpt-6-luna"]);

//  #4940 — 기본 모델은 opus(상민님 2026-10-23 «기본 모델 opus high로 해. 클로드의 경우.»). 종전 fable · high.
t("C1 claude — 새 세션 화면과 같은 opus · high", () => {
  assert.deepEqual(sessionFlagDefaults("claude"), { "--model": "opus", "--effort": "high" });
});

//  #6830 — 버전은 세션이 뜰 때 그 컴퓨터의 codex 가 아는 것에서 고른다(전에는 판마다 아는 버전이 달라 옛 판에도 있는 gpt-6-sol 로 두었다).
t("C2 codex — gpt-sol · medium, 그 모델이 그 강도를 받는다", () => {
  const f = sessionFlagDefaults("codex");
  assert.deepEqual(f, { "--model": "gpt-sol", "--effort": "medium" });
  const codex = HARNESSES.find((h) => h.key === "codex")!;
  assert.ok(codex.effortsByModel?.[f["--model"]!]?.includes(f["--effort"]!), "모델이 받지 않는 강도를 고르면 createSession 이 400 이다");
});

t("C3 antigravity — 모델 기본이 없으면 싣지 않는다(계정 기본) · 강도만 medium", () => {
  assert.deepEqual(sessionFlagDefaults("antigravity"), { "--effort": "medium" });
});

t("C4 grok — 모델만(grok) · 강도 기본이 없으면 싣지 않는다", () => {
  assert.deepEqual(sessionFlagDefaults("grok"), { "--model": "grok" });
});

t("C5·C6 기본을 선언하지 않은 하네스·셸·모르는 하네스는 빈 값", () => {
  assert.deepEqual(sessionFlagDefaults("opencode"), {});
  assert.deepEqual(sessionFlagDefaults("shell"), {});
  assert.deepEqual(sessionFlagDefaults("nope"), {});
});

t("C7 선언값이 choices 밖이면(낡은 모델) 그 플래그를 싣지 않는다 · 고르기가 아닌 플래그도", () => {
  const fake: Harness[] = [{
    key: "x", label: "X", bin: "x", provider: { id: "o", label: "O" },
    flags: [
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "a"], default: "gone" },
      { name: "--effort", label: "강도", desc: "", type: "select", choices: ["", "low"], default: "low" },
      { name: "--fast", label: "빠르게", desc: "", type: "bool", default: "1" },
    ],
  } as Harness];
  assert.deepEqual(sessionFlagDefaults("x", fake), { "--effort": "low" });
});

t("C9 기본 강도가 기본 모델의 허용 밖이면 강도를 싣지 않는다 — 세션 생성 400 으로 리브가 안 열리는 것보다 낫다", () => {
  const fake: Harness[] = [{
    key: "y", label: "Y", bin: "y", provider: { id: "o", label: "O" },
    flags: [
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "m1"], default: "m1" },
      { name: "--effort", label: "강도", desc: "", type: "select", choices: ["", "low", "ultra"], default: "ultra" },
    ],
    effortsByModel: { m1: ["low"] },
  } as Harness];
  assert.deepEqual(sessionFlagDefaults("y", fake), { "--model": "m1" });
  const ok: Harness[] = [{ ...fake[0]!, effortsByModel: { m1: ["low", "ultra"] } } as Harness];
  assert.deepEqual(sessionFlagDefaults("y", ok), { "--model": "m1", "--effort": "ultra" }, "허용되는 강도까지 버린다");
});

t("C8 실제 카탈로그 전부 — 돌려준 값이 세션 생성 검증(choices · 모델별 강도)을 통과한다", () => {
  for (const h of HARNESSES) {
    const f = sessionFlagDefaults(h.key);
    for (const [name, v] of Object.entries(f)) {
      const def = h.flags.find((x) => x.name === name);
      assert.ok(def && def.choices?.includes(v), `${h.key} ${name}=${v} 가 허용 목록 밖`);
    }
    const m = f["--model"], e = f["--effort"];
    if (m && e && h.effortsByModel?.[m]) assert.ok(h.effortsByModel[m]!.includes(e), `${h.key} ${m} 는 ${e} 를 안 받는다`);
  }
});

// ── E. 리브 세션의 두 등급(#6080 원준님 2026-12-11 «기본 sonnet, 2턴만 opus») ──
//  엣지 표: 하네스 × 등급 → 플래그 / 지금 세션 플래그 → 2턴 직전 올릴 명령.
t("E1 ★claude 대화 등급 = sonnet · high (리브가 보통 뜨는 값)", () => {
  assert.deepEqual(livSessionFlags("claude", "chat"), { "--model": "sonnet", "--effort": "high" });
});
t("E2 ★claude 증류 등급 = 새 세션 화면 기본 opus · high", () => {
  assert.deepEqual(livSessionFlags("claude", "distill"), sessionFlagDefaults("claude"));
  assert.deepEqual(livSessionFlags("claude", "distill"), { "--model": "opus", "--effort": "high" });
});
t("E3 나누지 않은 하네스는 두 등급이 같다 — 떠 있는 채로 못 올리는 하네스의 2턴이 낮은 등급으로 돌지 않게", () => {
  for (const k of ["antigravity", "grok", "opencode", "cursor", "shell", "nope"]) {
    assert.deepEqual(livSessionFlags(k, "chat"), livSessionFlags(k, "distill"), k);
  }
});
t("E4 덮는 값이 그 하네스 choices 밖이면 버리고 새 세션 기본을 쓴다(낡은 값으로 세션 생성 400 금지)", () => {
  assert.deepEqual(livSessionFlags("claude", "chat", HARNESSES, { claude: { "--model": "gone-model", "--effort": "low" } }),
    { "--model": "opus", "--effort": "low" });
});
t("E5 덮은 모델이 덮은 강도를 안 받으면 강도를 싣지 않는다", () => {
  const fake: Harness[] = [{
    key: "y", label: "Y", bin: "y", provider: { id: "o", label: "O" },
    flags: [
      { name: "--model", label: "모델", desc: "", type: "select", choices: ["", "big", "small"], default: "big" },
      { name: "--effort", label: "강도", desc: "", type: "select", choices: ["", "low", "ultra"], default: "ultra" },
    ],
    effortsByModel: { big: ["low", "ultra"], small: ["low"] },
  } as Harness];
  assert.deepEqual(livSessionFlags("y", "chat", fake, { y: { "--model": "small" } }), { "--model": "small" });
});
t("E6 ★대화 등급 세션(sonnet/high) → 2턴 직전 /model opus 하나만(강도는 이미 high)", () => {
  assert.deepEqual(livDistillRaise("claude", { "--model": "sonnet", "--effort": "high", "@auto_mode": "1" }), [{ axis: "model", value: "opus" }]);
});
t("E7 이미 증류 등급(#6080 이전에 연 리브 세션 opus/high) → 올리지 않는다", () => {
  assert.deepEqual(livDistillRaise("claude", { "--model": "opus", "--effort": "high" }), []);
});
t("E8 장부가 없으면(세션 상태를 못 읽음) 올리지 않는다 · 장부 flags 가 비면(CLI 기본) 두 축 다 올린다", () => {
  assert.deepEqual(livDistillRaise("claude", null), []);
  assert.deepEqual(livDistillRaise("claude", undefined), []);
  assert.deepEqual(livDistillRaise("claude", {}), [{ axis: "model", value: "opus" }, { axis: "effort", value: "high" }]);
});
t("E9 강도만 낮으면 강도만 올린다 · 순서는 모델 → 강도", () => {
  assert.deepEqual(livDistillRaise("claude", { "--model": "opus", "--effort": "low" }), [{ axis: "effort", value: "high" }]);
  assert.deepEqual(livDistillRaise("claude", { "--model": "haiku", "--effort": "low" }).map((r) => r.axis), ["model", "effort"]);
});
t("E10 떠 있는 채로 못 바꾸는 하네스(runtimeCmd 없음 — antigravity · opencode)는 올리지 않는다", () => {
  assert.deepEqual(livDistillRaise("antigravity", {}), []);
  assert.deepEqual(livDistillRaise("opencode", {}), []);
  //  codex 는 명령이 있다 — 다만 판이 그 명령을 알 때만(≥0.166.0) 스윕이 친다(second-turn-sweep raiseLivForDistill — liv-session.test 가 잰다).
});
// ── E12~ codex(#6302 · #6830) — 0.166 부터 떠 있는 채로 `/model <모델> --reasoning=<강도>` 한 줄로 바뀐다(catalog runtimeCmd · 판 문은
//  codex-runtime-switch). 두 등급이 같으므로 다른 모델로 바꿔 둔 세션만 올라간다. 떠 있는 codex 는 계열 이름을 모르니 그 컴퓨터의 이름으로 친다.
t("E12 ★codex 는 두 등급이 같다 — 새 세션 화면 기본(gpt-sol · medium). 방금 연 세션에는 2턴 직전에 칠 것이 없다", () => {
  assert.deepEqual(livSessionFlags("codex", "chat"), { "--model": "gpt-sol", "--effort": "medium" });
  assert.deepEqual(livSessionFlags("codex", "chat"), livSessionFlags("codex", "distill"));
  assert.deepEqual(livSessionFlags("codex", "distill"), sessionFlagDefaults("codex"));
  for (const opened of ["gpt-sol", "gpt-6.2-sol", "gpt-6-sol"]) assert.deepEqual(livDistillCommands("codex", { "--model": opened, "--effort": "medium" }, now), { cmds: [], set: {} }, `🔴 버전만 다른 ${opened} 에서 다시 바꿨다`);
});
t("E12b claude 의 대화 등급 = 무인 자동화 수준 — 두 값이 갈리면 한쪽만 바꾼 것이다", () => {
  assert.deepEqual(livSessionFlags("claude", "chat"), { "--model": AUTOMATION_DEFAULTS.claude!.model, "--effort": AUTOMATION_DEFAULTS.claude!.effort });
});
t("E13 다른 계열로 바꿔 둔 codex 리브 세션 → 2턴 직전 모델 축만 다르다(강도는 이미 medium)", () => {
  assert.deepEqual(livDistillRaise("codex", { "--model": "gpt-6-luna", "--effort": "medium", "@auto_mode": "1" }), [{ axis: "model", value: "gpt-sol" }]);
});
t("E14 ★codex 는 모델을 올릴 때 강도를 함께 적은 한 줄만 친다 — `/model <모델>` 만 치면 강도가 그 모델 기본으로 되돌아간다(실측 0.166.0)", () => {
  assert.deepEqual(livDistillCommands("codex", { "--model": "gpt-6-luna", "--effort": "medium", "@auto_mode": "1" }, now),
    { cmds: ["/model gpt-6.2-sol --reasoning=medium"], set: { "--model": "gpt-6.2-sol", "--effort": "medium" } });
  assert.deepEqual(livDistillCommands("codex", { "--model": "gpt-6-luna", "--effort": "low" }, now),
    { cmds: ["/model gpt-6.2-sol --reasoning=medium"], set: { "--model": "gpt-6.2-sol", "--effort": "medium" } });
});
t("E14b ★그 컴퓨터의 모델을 모르면 모델은 올리지 않는다 — 계열 이름을 치면 떠 있는 codex 가 거절한다", () => {
  assert.deepEqual(livDistillCommands("codex", { "--model": "gpt-6-luna", "--effort": "medium" }, () => ""), { cmds: [], set: {} });
  assert.deepEqual(livDistillCommands("codex", { "--model": "gpt-6-luna", "--effort": "low" }, () => ""), { cmds: ["/model --reasoning=medium"], set: { "--effort": "medium" } });
});
t("E15 codex 강도만 낮으면 강도만 바꾸는 한 줄(모델은 그대로) · 장부가 없으면 아무것도 안 친다", () => {
  assert.deepEqual(livDistillCommands("codex", { "--model": "gpt-6-sol", "--effort": "low" }, now), { cmds: ["/model --reasoning=medium"], set: { "--effort": "medium" } });
  assert.deepEqual(livDistillCommands("codex", null, now), { cmds: [], set: {} });
});
t("E16 claude 는 종전 그대로 축마다 한 줄(두 축을 한 줄로 바꾸는 명령이 없다)", () => {
  assert.deepEqual(livDistillCommands("claude", { "--model": "sonnet", "--effort": "high" }), { cmds: ["/model opus"], set: { "--model": "opus" } });
  assert.deepEqual(livDistillCommands("claude", { "--model": "haiku", "--effort": "low" }),
    { cmds: ["/model opus", "/effort high"], set: { "--model": "opus", "--effort": "high" } });
  assert.deepEqual(livDistillCommands("antigravity", {}), { cmds: [], set: {} });
});
t("E11 실제 카탈로그 전부 — 대화 등급 값도 세션 생성 검증(choices · 모델별 강도)을 통과한다", () => {
  for (const h of HARNESSES) {
    const f = livSessionFlags(h.key, "chat");
    for (const [name, v] of Object.entries(f)) {
      const def = h.flags.find((x) => x.name === name);
      assert.ok(def && def.choices?.includes(v), `${h.key} ${name}=${v} 가 허용 목록 밖`);
    }
    const m = f["--model"], e = f["--effort"];
    if (m && e && h.effortsByModel?.[m]) assert.ok(h.effortsByModel[m]!.includes(e), `${h.key} ${m} 는 ${e} 를 안 받는다`);
  }
});

// ── D. 리브 세션이 그 값을 실제로 싣는다(소스 구조 — 세션 생성은 tmux·DB 가 필요하다) ──
const code = (s: string): string => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
const SESSION = code(readFileSync(new URL("../org/liv/session.js", import.meta.url).pathname.replace("/dist/", "/src/").replace(/\.js$/, ".ts"), "utf8"));
t("D 리브 세션은 고른 하네스의 새 세션 기본을 싣는다(빈 flags 로 열지 않는다)", () => {
  const open = SESSION.slice(SESSION.indexOf("export async function openLivSession"), SESSION.indexOf("export function serialByKey"));
  assert.ok(open.length > 100, "openLivSession 을 못 찾았다 — 검사가 헛돈다");
  //  #5058 — 모델·추론강도 기본 위에 오토모드 표식을 얹는다(자동 승인은 끈 채 — 오토모드는 catalog autoModeArgv).
  //  #6080 — 값은 등급 함수(livSessionFlags)에서 온다. 등급을 안 주면 대화 등급.
  assert.match(open, /harness, flags: \{ \.\.\.livSessionFlags\(harness, o\.tier \?\? "chat"\), \[AUTO_MODE_FLAG\]: "1" \}, autoApprove: false,/, "★ 리브 세션이 모델·추론강도를 지정하지 않는다");
  assert.doesNotMatch(open, /flags: \{\}/, "빈 flags 로 연다");
});

console.log(`session-flag-defaults.test: ${pass} ok`);
