import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (name: string): string => readFileSync(new URL(`../../src/terminal/${name}`, import.meta.url), "utf8");
const between = (text: string, from: string, to: string): string => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `검사할 코드 구간을 못 찾았습니다: ${from}`);
  return text.slice(start, end);
};

test("프로젝트 노드의 지연 첫 입력은 후속 입력과 같은 단일 전달기를 쓴다", () => {
  const block = between(source("session-launch.ts"), "    if (plan.deferredPrompt) {", "    await rememberUsedModel(");
  assert.match(block, /deliverPrompt\(/, "지연 첫 입력도 공통 전달 판정을 거쳐야 한다");
  assert.doesNotMatch(block, /await injectDeferredFirstPrompt\(/, "Codex 여부를 보지 않고 PTY에 직접 넣으면 안 된다");
});
