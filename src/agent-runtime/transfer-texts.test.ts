import test from "node:test";
import assert from "node:assert/strict";
import { recoveredText } from "./transfer-texts.js";

test("끊긴 뒤의 안내 — 요청을 다시 전할 때만 기다리라고 하고, 사용자에게 다시 보내 달라고 하지 않게 한다(#6706)", () => {
  const say = (o: { replay?: number; dropped?: number }) => recoveredText({ from: "맥", to: "중앙 컴퓨터", at: 0, replay: 0, effects: [], ...o });
  const wait = /바로 다음 말로 다시 전합니다\. 사용자에게 다시 보내 달라고 하지 말고 기다렸다가/, go = /하던 일이 있으면 위 기록을 보고 이어서 진행하세요/, stop = /사용자가 멈춘 요청이 있습니다/;
  for (const [o, want] of [[{ replay: 1 }, [true, false, false]], [{ replay: 1, dropped: 1 }, [true, false, true]], [{ dropped: 1 }, [false, false, true]], [{}, [false, true, false]]] as const)
    assert.deepEqual([wait, go, stop].map(r => r.test(say(o))), want, JSON.stringify(o));
});
