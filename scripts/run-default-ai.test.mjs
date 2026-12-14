// 새 세션을 어느 AI 로 열까의 기본값(web/lib/run-default-ai.ts, #6015 후속 — 원준 2026-12-10 «클로드는 로그인한 적도 없는데 첫 세션이 클로드로 실행됨»).
//  이게 틀리면: ChatGPT 하나만 연결한 사람의 새 세션이 연결하지 않은 Claude 로 열리거나, Claude 를 골라 둔 사람이 갑자기 다른 AI 로 열리거나,
//   그 컴퓨터가 띄울 수 없는 AI 로 세션을 만든다.
//  원본(ts)을 esbuild 로 바로 묶어 돌린다 — 빌드가 없어도 건너뛰지 않는다. RUN_DEFAULT_AI_SRC 로 다른 원본(fail-first)을 물릴 수 있다.
import path from "node:path";
import { buildSync } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = process.env.RUN_DEFAULT_AI_SRC || path.join(ROOT, "web/lib/run-default-ai.ts");
const js = buildSync({ entryPoints: [SRC], bundle: true, format: "esm", write: false, platform: "neutral", target: "es2020", logLevel: "silent" }).outputFiles[0].text;
const F = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));

let pass = 0, fail = 0;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (got, want, name) => { if (eq(got, want)) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name} — 기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(got)}`); } };

// 고르기 — [행, 기억, 그 컴퓨터가 띄우는 AI, 연결한 AI, 기대]
const D = [
  ["D1 기억한 AI 가 먼저다(연결한 것이 따로 있어도)", "codex", ["claude", "codex"], ["claude"], "codex"],
  ["D2 고른 적 없음 · ChatGPT 만 연결 → codex", "", ["claude", "codex"], ["codex"], "codex"],
  ["D3 고른 적 없음 · 연결 없음 → claude", "", ["claude", "codex"], [], "claude"],
  ["D4 고른 적 없음 · 연결 모름 → claude", "", ["claude", "codex"], null, "claude"],
  ["D5 둘 다 연결 → 화면 순서의 첫 AI", "", ["claude", "codex"], ["codex", "claude"], "claude"],
  ["D6 연결 없음 · 그 컴퓨터가 Claude 를 못 띄움 → 첫 AI", "", ["codex", "grok"], [], "codex"],
  ["D7 기억한 AI 를 그 컴퓨터가 못 띄움 → 연결한 AI", "claude", ["codex"], ["codex"], "codex"],
  ["D8 기억한 AI 를 못 띄움 · 연결 없음 → claude", "cursor", ["claude", "codex"], [], "claude"],
  ["D9 후보 모름 · 기억 있음 → 기억", "codex", [], [], "codex"],
  ["D10 후보 모름 · 고른 적 없음 · 연결 있음 → 연결한 첫 AI", "", [], ["codex"], "codex"],
  ["D11 후보 모름 · 연결 모름 → claude", "", [], null, "claude"],
  ["D12 연결했지만 그 컴퓨터가 못 띄우는 AI 는 건너뛴다", "", ["claude", "codex"], ["opencode", "codex"], "codex"],
  ["D13 후보 모름 · 연결 없음 → claude", "", [], [], "claude"],
  ["D14 후보 하나(경계) · 연결한 것은 다른 AI → 그 하나", "", ["codex"], ["claude"], "codex"],
  ["D15 기억한 AI 를 못 띄움 · Claude 도 없음 → 연결한 AI(첫 후보가 아니다)", "cursor", ["codex", "grok"], ["grok"], "grok"],
];
for (const [name, remembered, candidates, connected, want] of D) check(F.defaultRunAi({ remembered, candidates, connected }), want, name);

// 기억 읽기
check(F.rememberedAi({ harness: "codex" }), "codex", "R1 기억한 AI");
check(F.rememberedAi({ harness: "shell" }), "", "R2 셸은 AI 가 아니다");
check([{}, { harness: "" }, { harness: 3 }, null, undefined, "codex", ["codex"]].map((p) => F.rememberedAi(p)), ["", "", "", "", "", "", ""], "R3 빈 값 · 글자가 아님 · 객체가 아님 · 배열 → 없음");

// 연결 읽기
const row = (key, loggedIn, extra) => ({ key, label: key, loggedIn, ...extra });
check(F.connectedOf({ accounts: [row("claude", false), row("codex", true)] }), ["codex"], "C1 연결됨이라고 확인된 것만");
check(F.connectedOf({ accounts: [row("antigravity", null), row("codex", true)] }), ["codex"], "C2 모름(null)은 넣지 않는다");
check(F.connectedOf({ accounts: [row("grok", true, { installed: false }), row("codex", true, { installed: true }), row("claude", true, { installed: null })] }), ["codex", "claude"], "C3 이 서버에 안 깔린 것은 넣지 않는다(모름은 둔다)");
check([F.connectedOf(null), F.connectedOf({}), F.connectedOf({ accounts: "x" }), F.connectedOf("x")], [null, null, null, null], "C4 답을 못 읽음 → 모름(null)");
check(F.connectedOf({ accounts: [] }), [], "C5 빈 답 → 연결한 것이 없다(빈 목록 — 모름과 다르다)");
check(F.connectedOf({ accounts: [null, "codex", { key: 7, loggedIn: true }, { loggedIn: true }, row("codex", true)] }), ["codex"], "C6 줄이 객체가 아님 · key 가 글자가 아님 → 제외");
check(F.connectedOf({ accounts: [row("codex", true), row("codex", true)] }), ["codex"], "C7 같은 AI 두 번 → 한 번");

// (#6237) 내 컴퓨터 로그인(pc 칸) — 상민 2026-12-14 «AI 로그인은 PC 에 한 번». 중앙(loggedIn)이 아니어도 내 컴퓨터에 로그인돼 있으면 연결한 AI 다.
check(F.connectedOf({ accounts: [row("claude", false, { pc: { loggedIn: true, node: "mac" } }), row("codex", true)] }), ["claude", "codex"], "C8 ★ 내 컴퓨터에만 로그인한 AI 도 연결한 AI");
check(F.connectedOf({ accounts: [row("claude", false, { pc: { loggedIn: null } }), row("codex", false, { pc: { loggedIn: false } })] }), [], "C9 내 컴퓨터 모름 · 로그인 전은 넣지 않는다");
check(F.connectedOf({ accounts: [row("grok", false, { installed: false, pc: { loggedIn: true } })] }), ["grok"], "C10 중앙에 안 깔린 AI 라도 내 컴퓨터에 로그인돼 있으면 연결");
check([F.pcLoginOf(row("c", null, { pc: { loggedIn: true } })), F.pcLoginOf(row("c", null, { pc: { loggedIn: false } })), F.pcLoginOf(row("c", null)), F.pcLoginOf(row("c", null, { pc: { loggedIn: "true" } })), F.pcLoginOf(null)],
  [true, false, null, null, null], "C11 줄의 내 컴퓨터 로그인 — 불이 아니거나 칸이 없으면 모름");
check(F.centralLoginsOf({ accounts: [row("claude", true), row("codex", false), row("antigravity", null), row("grok", true, { installed: false })] }),
  { claude: true, codex: false, antigravity: null, grok: null }, "C12 중앙 로그인 표 — 확인된 것만 참 · 거짓, 모름 그대로 · 중앙에 안 깔린 AI 는 모름(로그인하라고 말하지 않는다)");
check([F.centralLoginsOf(null), F.centralLoginsOf({}), F.centralLoginsOf({ accounts: "x" })], [null, null, null], "C13 중앙 로그인 표 — 답을 못 읽음 → null");
check(F.centralLoginsOf({ accounts: [row("claude", true), row("claude", false)] }), { claude: true }, "C14 같은 AI 두 번 → 앞의 것");

console.log(fail ? `\n${fail}건 실패 · ${pass}건 통과` : `\nrun-default-ai: ${pass}건 통과`);
process.exit(fail ? 1 : 0);
