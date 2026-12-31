// 모델을 버전에 묶지 않기(#6830, model-line.ts) — 어떤 이름을 고르나 · 도구가 찍은 글을 어떻게 읽나 · 묻는 일이 일을 막지 않나.
//  목록과 글은 실제 도구가 찍은 것이다(2026-12-30: codex 0.180.0 · grok 1.0.60 · agy 1.6.6 · opencode 1.19.0). 행 번호는 사양 엣지 표의 행이다.
import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MODEL_LINE_JS, MODEL_LIST, listModels, modelNames, newestModel } from "./model-line.js";

const CODEX = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"];
const json = (models: unknown): string => JSON.stringify({ models });
const listed = json([...CODEX.map((slug) => ({ slug, visibility: "list", description: "Use gpt-9-sol when gpt-9.9-terra is busy." })),
  { slug: "gpt-reserve", visibility: "hide" }, { slug: "gpt-99-sol", visibility: "hide" }, { slug: "codex-auto-review", visibility: "hide" }]);

const GROK = "You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n";
const AGY = "Fetching available models...\ngemini-helium-high\tGemini Helium (High)\ngemini-helium-low\tGemini Helium (Low)\ngemini-4-hydrogen-high\tGemini Hydrogen (High)\n";
const OPENCODE = "opencode/big-pickle\nopencode/mimo-v2.6-flash-free\nopencode/nemotron-3.5-super-vl-free\n";

const picks: Array<[row: string, want: string, names: string[], expected: string]> = [
  ["A1 목록에 있으면 그대로다 — 사람이 고른 버전을 바꾸지 않는다", "gpt-6.1-sol", CODEX, "gpt-6.1-sol"],
  ["A2 ★ 없어진 모델은 같은 계열의 가장 새 것", "gpt-5.6-sol", CODEX, "gpt-6.2-sol"],
  ["A3 ★ 다른 계열로 넘어가지 않는다", "gpt-5.6-terra", CODEX, "gpt-6.1-terra"],
  ["A4 ★ 계열 이름 — 목록의 순서가 아니라 버전으로 고른다", "gpt-sol", ["gpt-6-sol", "gpt-6.2-sol", "gpt-6.1-sol"], "gpt-6.2-sol"],
  ["A5 버전은 숫자로 견준다", "gpt-sol", ["gpt-6.9-sol", "gpt-6.10-sol", "gpt-6.2-sol"], "gpt-6.10-sol"],
  ["A6 같은 버전이면 앞선 것", "gpt-sol", ["gpt-6-sol", "gpt-6.0-sol"], "gpt-6-sol"],
  ["A6 자릿수가 많은 쪽이 새 것", "gpt-sol", ["gpt-6-sol", "gpt-6.0.1-sol"], "gpt-6.0.1-sol"],
  ["A7 계열이 없으면 모델을 정하지 않는다", "gpt-sol", ["gpt-6.1-terra"], ""],
  ["A8 계열이 없어도 버전이 든 이름은 지킨다", "gpt-5.6-sol", ["gpt-6.1-terra"], "gpt-5.6-sol"],
  ["A9 빈 목록 — 계열 이름", "gpt-sol", [], ""],
  ["A9 빈 목록 — 버전이 든 이름", "gpt-5.6-sol", [], "gpt-5.6-sol"],
  ["A10 버전이 없는 모델은 그 이름뿐이다", "opencode/big-pickle", ["opencode/big-pickle"], "opencode/big-pickle"],
  ["A10 그 모델이 없어졌다", "opencode/big-pickle", ["opencode/mimo-v2.5-free"], ""],
  ["A12 이름이 회사와 버전뿐인 모델", "grok", ["grok-4.6", "grok-4.5"], "grok-4.6"],
  ["A13 뒤에 붙은 말이 다르면 다른 계열이다", "grok", ["grok-4-fast"], ""],
  ["A14 강도까지 이름인 모델", "gemini-flash-high", ["gemini-3.8-flash-low", "gemini-3.8-flash-high", "gemini-3.10-flash-high", "gemini-3.7-flash-high"], "gemini-3.10-flash-high"],
  ["A15 버전을 - 로 적는 모델 — 날짜는 버전이 아니다", "claude-sonnet", ["claude-sonnet-4-5", "claude-sonnet-4-6", "claude-sonnet-4-20250514"], "claude-sonnet-4-6"],
  ["A16 버전 앞에 v 가 붙은 모델", "opencode/mimo-free", ["opencode/mimo-v2-free", "opencode/mimo-v2.5-free"], "opencode/mimo-v2.5-free"],
  ["A17 빈 이름", "", CODEX, ""],
  ...["constructor", "__proto__", "toString"].map((n): [string, string, string[], string] => [`A11 객체의 이름(${n})에 속지 않는다`, n, CODEX, ""]),
];
for (const [row, want, names, expected] of picks) test(row, () => assert.equal(newestModel(want, names), expected));

test("B1 ★ codex 의 목록 — 숨긴 모델은 뺀다", () => assert.deepEqual(modelNames(listed + "\n"), CODEX));
test("B2 ★ 쓰다 만 JSON 은 글로 읽지 않는다 — 설명에 적힌 이름을 고르게 된다", () => {
  assert.match(listed.slice(0, 200), /gpt-9-sol/);
  assert.deepEqual(modelNames(listed.slice(0, 200)), []);
});
test("B3 · B4 빈 글과 이상한 모양", () => {
  for (const out of ["", "\n", "{}", "{", json(null), json({}), json("gpt-6-sol")]) assert.deepEqual(modelNames(out), [], out);
  const odd = [null, 3, "gpt-1-sol", {}, { slug: "gpt-2-sol" }, { visibility: "list" }, { slug: 4, visibility: "list" }, { slug: "--help", visibility: "list" }, { slug: "a b", visibility: "list" }, { slug: "x\n/quit", visibility: "list" }];
  assert.deepEqual(modelNames(json([...odd, { slug: "gpt-6-sol", visibility: "list" }])), ["gpt-6-sol"]);
});
test("B5 grok 의 글 — 안내에 적힌 낱말을 이름으로 읽지 않는다. 색이 섞여도 같다", () => {
  assert.deepEqual([...new Set(modelNames(GROK))], ["grok-4.6", "grok-4.5"]);
  assert.deepEqual([...new Set(modelNames(GROK.replace(/grok-[\d.]+/g, "\x1b[32m$&\x1b[0m")))], ["grok-4.6", "grok-4.5"]);
});
test("B7 agy · opencode 의 글 — 이름 옆의 설명은 읽지 않는다", () => {
  assert.deepEqual(modelNames(AGY), ["gemini-helium-high", "gemini-helium-low", "gemini-4-hydrogen-high"]);
  assert.deepEqual(modelNames(OPENCODE), ["opencode/big-pickle", "opencode/mimo-v2.6-flash-free", "opencode/nemotron-3.5-super-vl-free"]);
  assert.equal(newestModel("gemini-hydrogen-high", modelNames(AGY)), "gemini-4-hydrogen-high");
});
test("B8 · B9 문장 속의 이름은 읽지 않는다 — 줄의 첫 낱말만 이름이다", () => {
  const prose = "Error: gemini-3-flash-high is not available\nUse opencode/big-pickle instead\ngrok-4.6, grok-4.5\ngemini-3-flash-high.\n";
  assert.deepEqual(modelNames(prose), []);
  assert.deepEqual(modelNames("  * a-1:free (default)\r\n\tx/y/z-2.5\n- b-1"), ["a-1:free", "x/y/z-2.5", "b-1"]);
});
test("B6 agy 에 로그인하지 않았다", () => {
  assert.deepEqual(modelNames("Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n"), []);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-line-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
/** 흉내 낸 도구 — 받은 인자를 적고 본문을 돌린다. 실행 파일은 node 와 스크립트 두 칸이다(C7 — 윈도우의 도구가 이 꼴이다). */
let n = 0;
function tool(body: string): { bin: string[]; calls: () => string[][] } {
  const file = path.join(dir, `t${++n}.cjs`), log = `${file}.log`;
  fs.writeFileSync(file, `const fs = require("fs"); fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n${body}`);
  return { bin: [process.execPath, file], calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []) };
}
const say = (text: string): string => `process.stdout.write(${JSON.stringify(text)});`;
/** 바로 부른 답과, 글로 실어 다른 node 에서 부른 답(C6)이 같아야 한다. */
function ask(bin: string[], want: string, args = MODEL_LIST.codex!): string {
  const here = newestModel(want, listModels(cp, bin, args));
  const there = cp.spawnSync(process.execPath, ["-e", `const m=${MODEL_LINE_JS};process.stdout.write(m.newestModel(${JSON.stringify(want)},m.listModels(require("child_process"),${JSON.stringify(bin)},${JSON.stringify(args)})))`], { encoding: "utf8" });
  assert.equal(there.status, 0, there.stderr);
  assert.equal(there.stdout, here, "글로 실은 것의 답이 다르다");
  return here;
}

test("C5 · C6 · C7 ★ 도구에게 물어 고른다 — 출력이 커도 읽는다", () => {
  const t = tool(say(json([...CODEX.map((slug) => ({ slug, visibility: "list", description: "x".repeat(90_000) }))])));
  assert.equal(ask(t.bin, "gpt-sol"), "gpt-6.2-sol");
  assert.deepEqual(t.calls(), [["debug", "models"], ["debug", "models"]]);
  assert.equal(ask(tool(say(GROK)).bin, "grok", MODEL_LIST.grok!), "grok-4.6");
});
test("C1 · C2 ★ 도구가 없거나 실패하면 답을 지어내지 않는다", () => {
  const failed = tool(`${say(listed)} process.exitCode = 1;`);
  for (const bin of [[path.join(dir, "없음")], failed.bin, tool("process.kill(process.pid, 'SIGKILL')").bin]) {
    assert.equal(ask(bin, "gpt-sol"), "");
    assert.equal(ask(bin, "gpt-5.6-sol"), "gpt-5.6-sol");
  }
  assert.equal(failed.calls().length, 4);
});
test("C3 · C4 ★ 입력을 기다리는 도구에 매달리지 않는다", () => {
  const t = tool(`let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => { ${say(listed)} });`), at = Date.now();
  assert.deepEqual(listModels(cp, t.bin, []), CODEX);
  assert.ok(Date.now() - at < 10_000, "🔴 상한까지 기다렸다");
  const seen: Array<{ timeout?: number; killSignal?: string }> = [];
  listModels({ spawnSync: ((_b: string, _a: string[], o: { timeout?: number; killSignal?: string }) => { seen.push(o); return { status: null, stdout: "" }; }) as unknown as typeof cp.spawnSync }, ["x"], []);
  assert.deepEqual(seen.map((o) => [o.timeout, o.killSignal]), [[20_000, "SIGKILL"]], "🔴 답하지 않는 도구를 끊는 상한이 없다");
});
