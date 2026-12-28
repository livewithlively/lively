import test from "node:test";
import assert from "node:assert/strict";
import { leftOf, movedText, recoveredText, whyNotMoved } from "./transfer-texts.js";
import type { MoveRequest, Transfer } from "./turn-transfer.js";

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

test("다른 세션의 저장소나 git이 열지 못한 저장소를 두고 왔으면 그렇다고 알린다", () => {
  const skipped = [{ path: ".lively", reason: "local-state" }, ...["a", "b", "c", "d", "e", "f"].map(path => ({ path, reason: "other-session" }))], left = leftOf(skipped)!;
  assert.deepEqual([left, leftOf(skipped.slice(0, 1))], [{ others: { count: 6, paths: ["a", "b", "c", "d", "e"] } }, null]);
  const m = { from: { place: { kind: "node", id: "pc" } }, to: { place: { kind: "central" } }, request: { remaining: "이어서" } } as unknown as Transfer, p = { from: "맥", to: "중앙 컴퓨터" };
  const some = /다른 세션의 저장소는 가져오지 않았습니다\(a, b, c, d, e 외 1개\)/, none = /다른 세션의 저장소/;
  assert.match(movedText(m, { ...p, left })!, some); assert.doesNotMatch(movedText(m, p)!, none);
  assert.match(recoveredText({ ...p, at: 0, replay: 0, effects: [], left }), some); assert.doesNotMatch(recoveredText({ ...p, at: 0, replay: 0, effects: [] }), none);
  assert.match(recoveredText({ ...p, at: 0, replay: 0, effects: [], left: leftOf(skipped.slice(0, 2)) }), /가져오지 않았습니다\(a\)\. 셸은/);
  // 두 가지가 함께 있으면 까닭을 따로 말한다. git이 열지 못한 것은 앞 컴퓨터에 그대로 있다.
  const shut = { path: "묶음/dead", reason: "other-session", unreadable: true }, both = leftOf([...skipped.slice(0, 2), shut])!, dead = leftOf([shut]);
  assert.deepEqual([both, dead], [{ others: { count: 1, paths: ["a"] }, unreadable: { count: 1, paths: ["묶음/dead"] } }, { unreadable: { count: 1, paths: ["묶음/dead"] } }]);
  assert.match(movedText(m, { ...p, left: both })!, /다른 세션의 저장소는 가져오지 않았습니다\(a\)\. git으로 열 수 없는 저장소 폴더는 앞 컴퓨터에 그대로 두고 왔습니다\(묶음\/dead\)\. 셸은/);
  assert.match(recoveredText({ ...p, at: 0, replay: 0, effects: [], left: dead }), /확정한 상태입니다\. git으로 열 수 없는 저장소 폴더는 앞 컴퓨터에 그대로 두고 왔습니다\(묶음\/dead\)\. 셸은/);
});

test("에이전트가 청한 이동을 예약하지 못하면 까닭을 말한다", () => {
  const seat = { place: { kind: "central" as const }, why: null as string | null, os: "linux", isolated: true, cpus: 4, memMb: 8192 }, pc = { ...seat, place: { kind: "node" as const, id: "pc" } };
  const say = (q: Partial<MoveRequest>, ...choices: (typeof seat | typeof pc)[]) => whyNotMoved({ reason: "r", remaining: "m", tools: [], destination: { kind: "central" }, ...q }, { choices }), at = { destination: pc.place };
  assert.match(whyNotMoved({ reason: "r", remaining: "m", tools: [] }, null), /기록을 남기지 않는 세션이거나 .*한 번 더 하세요/);
  assert.match(say({ destination: undefined }, seat), /조건에 맞으면서/); assert.match(say(at, seat), /쓸 수 있는 컴퓨터가 아닙니다/);
  assert.match(say(at, { ...pc, why: "offline" }), /꺼져 있어요/); assert.match(say({}, { ...seat, why: "login" }), /중앙 컴퓨터에 AI 로그인이 없어/);
  assert.match(say({ cpus: 8 }, seat), /CPU가 부족/); assert.match(say({ memMb: 9000 }, seat), /메모리가 부족/); assert.match(say({ os: "win32" }, seat), /운영체제가 아닙니다/);
  assert.match(say({ tools: ["x"] }, seat), /도구를 빼고/); assert.match(say(at, { ...pc, isolated: false }), /사람이 화면에서/); assert.match(say({}, seat), /자리를 잡지 못했습니다\. 잠시 뒤/);
});
