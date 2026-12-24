import test from "node:test";
import assert from "node:assert/strict";
import { recoveredText } from "./transfer-texts.js";

test("끊긴 뒤의 안내 — 요청을 다시 전할 때만 기다리라고 하고, 사용자에게 다시 보내 달라고 하지 않게 한다(#6706)", () => {
  const say = (o: { replay?: number; dropped?: number }) => recoveredText({ from: "맥", to: "중앙 컴퓨터", at: 0, replay: 0, effects: [], ...o });
  const wait = /바로 다음 말로 다시 전합니다\. 사용자에게 다시 보내 달라고 하지 말고 기다렸다가/, go = /하던 일이 있으면 위 기록을 보고 이어서 진행하세요/, stop = /사용자가 멈춘 요청이 있습니다/;
  for (const [o, want] of [[{ replay: 1 }, [true, false, false]], [{ replay: 1, dropped: 1 }, [true, false, true]], [{ dropped: 1 }, [false, false, true]], [{}, [false, true, false]]] as const)
    assert.deepEqual([wait, go, stop].map(r => r.test(say(o))), want, JSON.stringify(o));
});
test("답을 하던 도중에 저장한 데서 이으면 하던 일을 계속하라고 하고, 사람이 멈춘 답이면 이어서 하지 말라고 한다(#6706)", () => {
  const say = (o: { replay?: number; dropped?: number; stopped?: boolean }) => recoveredText({ from: "맥", to: "중앙 컴퓨터", at: 0, replay: 0, effects: [], halfway: true, ...o });
  const go = /위 기록에 이어서 하던 일을 계속하세요/, later = /위 기록에 없는 요청은 라이블리가 다음 말로 다시 전합니다\. 사용자에게 다시 보내 달라고 하지 마세요/, halt = /이어서 하지 말고 사용자의 다음 말을 따르세요/, wait = /기다렸다가|하던 일이 있으면/;
  for (const [o, want] of [[{}, [true, false, false, false]], [{ replay: 1 }, [true, true, false, false]], [{ stopped: true }, [false, false, true, false]], [{ stopped: true, replay: 1 }, [false, true, true, false]], [{ replay: 1, dropped: 1 }, [true, true, false, false]]] as const)
    assert.deepEqual([go, later, halt, wait].map(r => r.test(say(o))), want, JSON.stringify(o));
});
