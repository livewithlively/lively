// 무인 자동화의 모델·추론강도 확정(automationFlags) — 사양 엣지 표를 행마다 고정한다(#4008).
//
// 왜 이 테스트가 있나(실측 2026-09-16, 원준님): 증류가 **페이블로** 돌아 토큰을 태웠다. 설정을 안 해서가
// 아니라, 설정을 **비워 두면 무엇이 되는지 아무도 정하지 않았기** 때문이다 — 빈 model 은 `--model` 자체를
// 생략했고, 그러면 그 CLI 계정의 기본 모델이 뜬다. CLI 기본은 우리가 정하는 값이 아니라 하네스가 올려
// 버리는 값이라(claude → fable), 라이블리는 «비우면 싼 모델» 을 약속한 적이 없는데 사용자는 그렇게 읽었다.
//
// 그래서 못박는 것:
//  ① **아는 하네스에서 빈 값은 «생략» 이 아니다** — 자동화 기본값이 반드시 붙는다(무인 배치의 상한을 우리가 쥔다).
//  ② **하네스가 모르는 모델도 생략이 아니다** — 기본값으로 갈아탄다. 종전엔 harnessFlagArgs 가 조용히 버려
//     다시 CLI 기본(=가장 비싼 모델)으로 떨어졌는데, 그게 정확히 고치려는 그 사고다.
//  ③ **모르는 하네스에서는 반대로 아무것도 안 붙인다** — 없는 모델 이름을 넘기면 하네스가 실행조차 못 한다.
// 사양·엣지 표 전문은 이 변경의 spec.md(#4008).
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { automationFlags, AUTOMATION_DEFAULTS, HARNESSES } from "./catalog.js";
import { codexScheduleArgv } from "../agent-jobs/runner.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

// ── 표 1~3행 — «미지정» 의 여러 모양은 전부 같은 뜻이다(기본값으로 채운다) ─────────────
t("1. claude — 아무것도 안 주면 sonnet/high(계정 기본 fable 로 떨어지지 않는다 · 2026-10-28)", () => {
  assert.deepEqual(automationFlags("claude", {}), { flags: { "--model": "sonnet", "--effort": "high" }, dropped: [] });
});

t("2. null 과 빈 문자열도 미지정이다", () => {
  assert.deepEqual(automationFlags("claude", { model: null, effort: "" }),
    { flags: { "--model": "sonnet", "--effort": "high" }, dropped: [] });
});

t("3. 공백만 있는 값도 미지정이다 — «갈아탐»으로 보고하지 않는다(경계)", () => {
  assert.deepEqual(automationFlags("claude", { model: "   " }),
    { flags: { "--model": "sonnet", "--effort": "high" }, dropped: [] });
});

// ── 표 4~5행 — 유효한 설정은 기본값을 이긴다. 축은 서로 독립이다 ────────────────────
t("4. 그 하네스가 아는 값이면 그대로 나간다", () => {
  // 기본값(sonnet/high)과 다른 값이어야 «존중했다» 와 «기본값으로 채웠다» 가 갈린다.
  assert.deepEqual(automationFlags("claude", { model: "haiku", effort: "xhigh" }),
    { flags: { "--model": "haiku", "--effort": "xhigh" }, dropped: [] });
});

t("5. 한 축만 지정하면 그 축만 존중하고 나머지 축을 기본값으로 채운다", () => {
  assert.deepEqual(automationFlags("claude", { model: "haiku" }),
    { flags: { "--model": "haiku", "--effort": "high" }, dropped: [] });
  assert.deepEqual(automationFlags("claude", { effort: "low" }),
    { flags: { "--model": "sonnet", "--effort": "low" }, dropped: [] });
});

// ── 표 6~8행 — 하네스별 자동화 기본값(2026-09-16 #4008 지시) ─────────────────────
//  이름에 버전이 없다 — 버전은 실행할 때 그 자리의 도구가 답한 목록에서 고른다(#6830 · node/model-line.ts).
t("6. codex — 미지정은 gpt-sol/medium", () => {
  assert.deepEqual(automationFlags("codex", {}),
    { flags: { "--model": "gpt-sol", "--effort": "medium" }, dropped: [] });
});

t("7. antigravity(제미나이) — 미지정은 gemini-hydrogen-high/high", () => {
  assert.deepEqual(automationFlags("antigravity", {}),
    { flags: { "--model": "gemini-hydrogen-high", "--effort": "high" }, dropped: [] });
});

t("8. grok — 미지정은 grok/medium", () => {
  assert.deepEqual(automationFlags("grok", {}),
    { flags: { "--model": "grok", "--effort": "medium" }, dropped: [] });
});

// ── 표 9~10행 — 하네스가 모르는 값은 **버리지 않고 기본값으로 갈아탄다**(이 결함의 핵심) ──
t("9. 하네스를 바꿔 남아 있던 남의 모델 이름은 그 하네스의 기본값으로 대체된다", () => {
  //  codex 로 도는데 설정엔 claude 별칭이 남아 있는 상황 — 하네스를 바꿔도 model 은 남으므로 흔하다.
  //  effort 'low' 는 codex 도 아는 값이라 그대로 존중한다(축 독립).
  assert.deepEqual(automationFlags("codex", { model: "opus", effort: "low" }),
    { flags: { "--model": "gpt-sol", "--effort": "low" }, dropped: ["--model=opus"] });
});

// ── 표 9-1행 — 버전까지 적어 저장한 모델(#6830) ─────────────────────────────────────────────
//  그 버전이 없어졌는지는 실행할 자리의 도구만 안다. 여기서 버리면 사람이 고른 계열까지 잃고(terra → sol), 살아 있는 버전도 못 쓴다.
t("9-1. ★ 버전이 든 모델은 그대로 나간다 — 없어진 버전도 여기서 버리지 않는다", () => {
  for (const model of ["gpt-6.1-sol", "gpt-5.6-terra", "gpt-5.6-luna"])
    assert.deepEqual(automationFlags("codex", { model, effort: "high" }), { flags: { "--model": model, "--effort": "high" }, dropped: [] });
});

t("9-2. 계열이 통째로 없어진 모델은 기본값으로 돌고, 무엇을 버렸는지 보고한다", () => {
  assert.deepEqual(automationFlags("antigravity", { model: "gemini-3.8-flash-high" }),
    { flags: { "--model": "gemini-hydrogen-high", "--effort": "high" }, dropped: ["--model=gemini-3.8-flash-high"] });
});

t("10. 추론강도도 같은 규칙 — antigravity 는 3단계뿐이라 xhigh 는 기본값으로 갈아탄다", () => {
  assert.deepEqual(automationFlags("antigravity", { model: "gemini-helium-low", effort: "xhigh" }),
    { flags: { "--model": "gemini-helium-low", "--effort": "high" }, dropped: ["--effort=xhigh"] });
});

// ── 표 11~13행 — **새로 도입한 표(AUTOMATION_DEFAULTS)에 그 하네스가 없을 때** ──────
//  이 셋이 이번 변경이 새로 만든 엣지다. 표를 도입하면 «표에 없는 하네스» 라는 자리가 함께 생기고,
//  거기서까지 기본값을 지어내면 **없는 모델 이름을 넘겨 하네스가 실행조차 못 한다** — 조용한 stall 이다.
t("11. 카탈로그엔 있지만 자동화 기본값이 없는 하네스는 아무 축도 붙이지 않는다", () => {
  assert.deepEqual(automationFlags("opencode", {}), { flags: {}, dropped: [] });
});

t("12. 그 하네스가 받는 값은 여전히 존중하고, 없는 플래그만 갈아탈 기본값 없이 버린다", () => {
  //  opencode 는 --model 은 받지만 --effort 플래그 자체가 없다(카탈로그 실측).
  assert.deepEqual(automationFlags("opencode", { model: "opencode/big-pickle", effort: "high" }),
    { flags: { "--model": "opencode/big-pickle" }, dropped: ["--effort=high"] });
});

t("13. 아예 모르는 하네스는 설정값도 넘기지 않는다(넘기면 실행 자체가 안 된다)", () => {
  assert.deepEqual(automationFlags("nope", { model: "sonnet" }), { flags: {}, dropped: ["--model=sonnet"] });
});

// ── 표 14행 — 기본값 표 자체의 오타 가드 ────────────────────────────────────────
//  기본값에 존재하지 않는 모델 이름이 들어가면 그 하네스의 무인 배치가 **통째로** 죽는다(실행 즉시 실패).
//  위 1~10행은 값을 그대로 적어 두기 때문에 «표와 카탈로그가 함께 틀린» 경우를 못 잡는다 — 그래서 대조한다.
t("14. 모든 자동화 기본값은 그 하네스의 카탈로그 choices 에 실재한다", () => {
  for (const [key, def] of Object.entries(AUTOMATION_DEFAULTS)) {
    const h = HARNESSES.find((x) => x.key === key);
    assert.ok(h, `자동화 기본값에 카탈로그에 없는 하네스가 있다: ${key}`);
    for (const [flag, want] of [["--model", def.model], ["--effort", def.effort]] as const) {
      const choices = h.flags.find((f) => f.name === flag)?.choices;
      assert.ok(choices?.includes(want), `${key} 의 ${flag} 기본값 '${want}' 이(가) 카탈로그 choices 에 없다`);
    }
  }
});

// ── 표 15행 — 사람에게 말하는 기본값이 실제와 같다(#6830) ────────────────────────────────
//  정리 업무의 설정 화면과 도구 설명은 이 표를 읽지 못해 값을 글로 적어 둔다. 기본값만 바꾸면 그 글이 옛 모델을 말한다
//  (실제로 도구 설명은 claude 기본값이 sonnet 으로 바뀐 뒤에도 두 달 동안 opus 라고 말했다).
t("15. 정리 업무의 설정 화면과 도구 설명이 말하는 기본값이 이 표와 같다", () => {
  const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  const ui = read("apps/builtin/distill/ui/run-config.ts");
  for (const [key, def] of Object.entries(AUTOMATION_DEFAULTS))
    assert.ok(ui.includes(`${key}: { model: '${def.model}', effort: '${def.effort}' }`), `설정 화면의 ${key} 기본값이 다르다`);
  const said = `(${Object.entries(AUTOMATION_DEFAULTS).map(([key, def]) => `${key}=${def.model}`).join(" · ")})`;
  for (const f of ["classifiers", "ingest-distillers", "managers"])
    assert.ok(read(`apps/builtin/distill/server/tools/${f}.ts`).includes(said), `${f} 도구 설명이 말하는 기본값이 다르다. 맞는 글: ${said}`);
});

//  다른 자리에 따로 적어 둔 모델도 카탈로그에 있는 이름이어야 한다 — 버전을 적으면 그 버전이 없어진 날 그 자리만 계속 실패한다.
t("16. ★ 화면과 실행기에 따로 적어 둔 모델이 모두 카탈로그의 이름이다(버전이 없다)", () => {
  const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8"), choices = (key: string): string[] => HARNESSES.find((h) => h.key === key)!.flags.find((f) => f.name === "--model")!.choices!.filter(Boolean);
  const found = (p: string, re: RegExp): string[] => { const m = re.exec(read(p)); assert.ok(m, `${p}: 모델을 적은 자리를 찾지 못했다`); return [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!).filter(Boolean); };
  const studio = (key: string): string[] => found("apps/builtin/builder/ui/studio-ai.ts", new RegExp(`key: '${key}', model: ('[^']+')`));
  assert.deepEqual(found("web/projects/selection.ts", /codex: \{ label: 'Codex'[^\n]*?models: \[([^\]]*)\]/), choices("codex"), "프로젝트 화면의 예비 목록");
  assert.deepEqual(found("web/projects/selection.ts", /claude: \{ label: 'Claude Code'[^\n]*?models: \[([^\]]*)\]/), choices("claude"), "프로젝트 화면의 예비 목록");
  for (const key of ["claude", "codex", "antigravity", "grok"]) assert.ok(choices(key).includes(studio(key)[0]!), `앱 빌더의 ${key}`);
  const runModels = [...read("apps/builtin/agent-record/ui/model.ts").match(/RUN_MODELS[^\n]*/)![0].matchAll(/value: '([^']*)'/g)].map((m) => m[1]!).filter(Boolean);
  assert.deepEqual(runModels.sort(), choices("claude").sort(), "에이전트 설정");
  const argv = codexScheduleArgv(null, null); assert.equal(argv[argv.indexOf("--model") + 1], AUTOMATION_DEFAULTS.codex!.model, "에이전트의 실행");
});

console.log(`terminal/catalog-automation.test OK (${pass})`);
