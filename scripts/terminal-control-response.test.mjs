import assert from "node:assert/strict";
import test from "node:test";
import { importTerminalModule } from "./standalone-terminal-env.mjs";

const { makeControl } = await importTerminalModule();
const encoder = new TextEncoder();

function receive(...chunks) {
  const events = [];
  const control = makeControl({
    write: (text) => events.push(["output", text]),
    backfill: (text) => events.push(["backfill", text]),
    state: (text) => events.push(["state", text]),
    onExit: () => events.push(["exit"]),
  });
  control.feed(encoder.encode("\x1bP1000p"));
  for (const chunk of chunks) control.feed(encoder.encode(chunk));
  return events;
}

test("psmux 입력 시간 초과 뒤에도 기존 화면 위에 앱의 새 출력이 이어진다", () => {
  // psmux 3.4.0은 키가 전달돼도 오류 블록을 보낸다(psmux/psmux#799).
  assert.deepEqual(receive(
    "%begin 1 1 1\r\nCodex prompt\r\n%end 1 1 1\r\n",
    "%begin 2 2 1\r\ncommand timed out\r\n%er",
    "ror 2 2 1\r\n%output %1 \\033[2;3Hx\r\n",
  ), [["backfill", "Codex prompt"], ["output", "\x1b[2;3Hx"]]);
});

test("실패 블록에 남은 상태와 부분 캡처는 적용하지 않는다", () => {
  const state = "__LTSTATE__ mux=psmux alt=0 cmd=codex";
  assert.deepEqual(receive(
    `%begin 1 1 1\n${state}\n%error 1 1 1\n`,
    "%begin 2 2 1\npartial screen\ncan't find pane\n%error 2 2 1\n",
    "%begin 3 3 1\n%error 3 3 1\n",
    `%begin 4 4 1\n${state}\n%end 4 4 1\n`,
  ), [["state", state]]);
});

test("앱이 출력한 오류 문구와 캡처에 담긴 다른 번호의 종료 표시는 그대로 표시한다", () => {
  assert.deepEqual(receive(
    "%output %1 command timed out\n",
    "%begin 1 1 1\n%error 1 2 1\ncommand timed out\n%end 1 1 1\n",
  ), [["output", "command timed out"], ["backfill", "%error 1 2 1\x1b[0m\r\ncommand timed out"]]);
});
