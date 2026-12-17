// #6446 — 실제 세션 화면에서 도구를 열고 닫고, 다른 대화 화면에도 같은 기록을 보낸다.
import assert from "node:assert/strict";
import path from "node:path";
import { findChrome } from "./headless-chrome.mjs";
import { runQueuedSayScenes } from "./queued-say-harness.mjs";

const chrome = findChrome();
if (!chrome) {
  console.log("skip  크롬이 없어 코덱스 대화 화면을 시험하지 않았습니다.");
  process.exit(0);
}
const r = await runQueuedSayScenes(chrome, "codex", process.env.SRC_ROOT || path.resolve(import.meta.dirname, ".."));
assert.ifError(r.fatal || r.err);
assert.deepEqual(r.pageErrors, []);
for (const v of [r.codex, r.claude, r.desktop]) assert.deepEqual(v.asks, ["한글로 확인"]);
assert.equal(r.codex.prompt, "›");
assert.equal(r.claude.prompt, "❯");
assert.equal(r.desktop.desktop, true);
assert.deepEqual(r.claude.heads, []);
assert.deepEqual(r.desktop.heads, []);
assert.match(r.codex.text, /OpenAI Codex/);
assert.deepEqual(r.gaps.map(n => Math.round(n * 100)), [100, 100, 100, 100, 100, 100]);
assert.ok(Math.abs(r.openGap - 1) < 0.01);
assert.equal(r.border, "1px");
assert.match(r.codex.text, /Started .*\/root\/check.*마지막 답입니다.*• 완료.*https:\/\/example.org\/log.*Completed .*\/root\/check.*Worked for 11s/);
assert.equal(r.code, "rgb(53, 123, 52)");
assert.equal(r.bold, "rgb(166, 38, 164)");
assert.deepEqual(r.dark, ["rgb(152, 195, 121)", "rgb(198, 120, 221)", "rgb(220, 223, 228)"]);
assert.doesNotMatch(r.codex.text, /Script completed|결과|No content|Claude/);
assert.deepEqual(r.codex.collapsed, Array(4).fill("false"));
assert.equal(r.codex.heads[3], "Ran 2 commands");
assert.match(r.codex.heads[0], /1 tool call · Called lively\.knowledge_get/);
assert.match(r.codex.heads[1], /2 tool calls · 실패 1 · Called lively\.test/);
assert.match(r.codex.heads[2], /2 tool calls · Called lively\.knowledge_get/);
assert.equal(r.expanded.aria, "true");
assert.match(r.expanded.text, /pwd.*결과.*<img src=x>가/);
assert.doesNotMatch(r.expanded.text, /Script completed|\[31m/);
assert.equal(r.expanded.injected, false);
assert.ok(r.expanded.overflow <= 0 && r.expanded.top > 0);
assert.equal(r.closed, "false");
assert.equal(r.errors.length, 1);
assert.match(r.errors[0], /false.*오류/);
assert.deepEqual(r.all, Array(4).fill("true"));
assert.deepEqual(r.none, Array(4).fill("false"));
console.log("코덱스 대화 보기, 명령·도구·대기 결과, 접기, 클로드·일반 대화 분리 통과");
