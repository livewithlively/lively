import test from "node:test";
import assert from "node:assert/strict";
import { foldedText, movedRunText, movedText, recoveredText } from "./transfer-texts.js";

test("끊긴 뒤의 안내 — 요청을 다시 전할 때만 기다리라고 하고, 사용자에게 다시 보내 달라고 하지 않게 한다(#6706)", () => {
  const say = (o: { replay?: number; dropped?: number }) => recoveredText({ from: "맥", to: "중앙 컴퓨터", at: 0, replay: 0, effects: [], ...o });
  const wait = /바로 다음 말로 다시 전합니다\. 사용자에게 다시 보내 달라고 하지 말고 기다렸다가/, go = /하던 일이 있으면 위 기록을 보고 이어서 진행하세요/, stop = /사용자가 멈춘 요청이 있습니다/;
  for (const [o, want] of [[{ replay: 1 }, [true, false, false]], [{ replay: 1, dropped: 1 }, [true, false, true]], [{ dropped: 1 }, [false, false, true]], [{}, [false, true, false]]] as const)
    assert.deepEqual([wait, go, stop].map(r => r.test(say(o))), want, JSON.stringify(o));
});
test("답을 하던 도중에 저장한 데서 이으면 하던 일을 계속하라고 하고, 사람이 멈춘 답이면 이어서 하지 말라고, 이미 마친 답이면 없는 것만 하라고 한다(#6706)", () => {
  const say = (o: { replay?: number; dropped?: number; over?: "stopped" | "ended" }) => recoveredText({ from: "맥", to: "중앙 컴퓨터", at: 0, replay: 0, effects: [], halfway: true, ...o });
  const go = /위 기록에 이어서 하던 일을 계속하세요/, later = /위 기록에 없는 요청은 라이블리가 다음 말로 다시 전합니다\. 사용자에게 다시 보내 달라고 하지 마세요/, halt = /이어서 하지 말고 사용자의 다음 말을 따르세요/, wait = /기다렸다가|하던 일이 있으면/, rest = /그 컴퓨터에서 끝났지만.*없는 것만 이어서 하세요/;
  for (const [o, want] of [[{}, [true, false, false, false, false]], [{ replay: 1 }, [true, true, false, false, false]], [{ over: "stopped" }, [false, false, true, false, false]], [{ over: "stopped", replay: 1 }, [false, true, true, false, false]], [{ over: "ended" }, [false, false, false, false, true]], [{ replay: 1, dropped: 1 }, [true, true, false, false, false]]] as const)
    assert.deepEqual([go, later, halt, wait, rest].map(r => r.test(say(o))), want, JSON.stringify(o));
});
test("git 정보가 망가져 두고 온 저장소가 있으면 어디에 남았는지 알린다. 사람이 옮긴 쉬는 세션도 이때만 말을 걸고, 자리를 옮기지 않았으면 두고 온 것이 없다(#6895)", () => {
  const at = (id: string) => ({ workspace: "w", run: "r", attempt: id, place: { kind: "node" as const, id }, identity: "i", harness: "claude" });
  const move = (chosen: boolean, to = "b") => ({ from: at("a"), to: at(to), request: { reason: "x", remaining: "보고서 마무리", tools: [], ...(chosen ? { chosen: true as const } : {}) } }) as never;
  const who = { from: "맥", to: "중앙 컴퓨터" }, left = ["app/api"], many = Array.from({ length: 21 }, (_, i) => "r" + i);
  const kept = /git 정보가 망가져 옮기지 못했습니다\. 맥에 그대로 있고, 커밋하지 않은 수정이 거기에만 있을 수 있습니다\.[^]*\n- app\/api(\n|$)/;
  assert.match(movedText(move(true), { ...who, left })!, kept);
  assert.equal(movedText(move(true), { ...who, left: [] }), null);
  assert.match(movedText(move(false), { ...who, left })!, new RegExp(kept.source + "[^]*이어서 할 일: 보고서 마무리$"));
  assert.match(movedRunText(move(true), { ...who, left }), kept);
  assert.doesNotMatch(movedText(move(false, "a"), { ...who, left })!, /망가져/);
  assert.match(recoveredText({ ...who, at: 0, replay: 0, effects: [], left }), kept);
  assert.doesNotMatch(recoveredText({ ...who, at: 0, replay: 0, effects: [] }), /망가져/);
  assert.match(movedText(move(true), { ...who, left: many })!, /\n- r19\n- …$/);
});
test("떠나지 못한 까닭은 어느 저장소인지까지 말한다(#6895)", () => {
  const m = { request: { reason: "x", remaining: "보고서 마무리", tools: [] } } as never;
  assert.match(foldedText(m, { code: "files", detail: { code: "broken-repo", path: "app/api" } }), /옮기지 못했습니다\(지금 일하는 저장소의 git 정보가 망가져 있습니다: app\/api\)\./);
  assert.match(foldedText(m, { code: "files", detail: { code: "too-large" } }), /\(폴더가 너무 큽니다\)\./);
  assert.match(foldedText(m, null), /옮기지 못했습니다\. 지금 자리에서/);
});
