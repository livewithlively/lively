import test from "node:test";
import assert from "node:assert/strict";
import { foldedText, leftOf, movedRunText, movedText, recoveredText, REOPENED, reopenedText, suddenEnd, whyNotMoved } from "./transfer-texts.js";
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
test("git 정보가 망가져 두고 온 저장소가 있으면 어디에 남았는지 알린다. 사람이 옮긴 쉬는 세션도 이때는 말을 걸고, 다른 세션의 저장소뿐이면 걸지 않는다(#6895)", () => {
  const skip = (path: string, unreadable?: true) => ({ path, reason: "other-session", ...(unreadable ? { unreadable } : {}) }), left = leftOf([skip("app/api", true)])!, others = leftOf([skip("web")])!;
  assert.deepEqual([left, leftOf([skip("web"), skip("app/api", true)])], [{ count: 0, paths: [], broken: { count: 1, paths: ["app/api"] } }, { ...others, broken: left.broken }]);
  const move = (chosen: boolean) => ({ from: { place: { kind: "node", id: "pc" } }, to: { place: { kind: "central" } }, request: { remaining: "보고서 마무리", ...(chosen ? { chosen } : {}) } }) as unknown as Transfer;
  const who = { from: "맥", to: "중앙 컴퓨터" }, kept = /git 정보가 망가져 옮기지 못한 저장소가 있습니다\(app\/api\)\. 맥에 그대로 있고, 커밋하지 않은 수정이 거기에만 있을 수 있습니다/;
  assert.match(movedText(move(true), { ...who, left })!, kept); assert.equal(movedText(move(true), { ...who, left: others }), null); assert.doesNotMatch(movedText(move(true), { ...who, left })!, /다른 세션의 저장소/);
  assert.match(movedText(move(false), { ...who, left })!, new RegExp(kept.source + "[^]*이어서 할 일: 보고서 마무리$")); assert.match(movedRunText(move(true), { ...who, left }), kept);
  assert.match(recoveredText({ ...who, at: 0, replay: 0, effects: [], left }), kept); assert.doesNotMatch(recoveredText({ ...who, at: 0, replay: 0, effects: [], left: others }), /망가져/);
});
test("혼자 꺼진 세션을 다시 열 때, 그 컴퓨터가 적어 둔 까닭과 그에 맞는 할 일을 말한다. 모르면 모른다고 한다(#6975)", () => {
  const unknown = /왜 꺼졌는지는 알 수 없습니다/, many = /한꺼번에 띄운 프로그램이 너무 많아 꺼졌습니다.*한 번에 띄우는 수를 줄이거나/, memory = /메모리가 모자라 꺼졌습니다.*session_resources로 메모리를 늘린 다음/, crash = /오류로 꺼졌습니다/;
  for (const [end, want] of [[null, [true, false, false, false]], [{ why: "processes", line: "x" }, [false, true, false, false]], [{ why: "memory", line: null }, [false, false, true, false]], [{ why: "crash", line: null }, [false, false, false, true]]] as const) {
    const said = reopenedText(end);
    assert.deepEqual([unknown, many, memory, crash].map(r => r.test(said)), want, JSON.stringify(end));
    assert.ok(said.startsWith(REOPENED) && /바깥에 이미 반영됐을 수 있는 일은 다시 하기 전에 결과를 확인하세요/.test(said), "첫 문장으로 센다. 확인하라는 말은 까닭과 상관없이 한다");
  }
  assert.match(reopenedText({ why: "crash", line: "panic: 고장" }), /꺼졌습니다\(panic: 고장\)\./); assert.doesNotMatch(reopenedText({ why: "crash", line: null }), /null|\(\)/);
});
test("이번에 꺼진 까닭만 읽는다. 앞서 꺼진 것이나 모르는 까닭, 까닭을 적지 않는 옛 게스트는 모르는 것으로 본다(#6975)", () => {
  const end = (o: object = {}) => ({ why: "processes", at: 900, line: "panic: x", ...o }), read = (r: Record<string, unknown> | null) => suddenEnd(r, 100);
  assert.deepEqual(read({ at: 1000, lastEnd: end() }), { why: "processes", line: "panic: x" }, "딱 그만큼 앞선 것까지");
  assert.deepEqual(read({ at: 1000, lastEnd: end({ line: 5 }) }), { why: "processes", line: null });
  for (const r of [{ at: 1001, lastEnd: end() }, { at: 1000, lastEnd: end({ why: "disk" }) }, { at: 1000, lastEnd: end({ why: "toString" }) }, { at: 1000, lastEnd: end({ at: undefined }) }, { lastEnd: end() }, { at: 1000 }, { at: 1000, lastEnd: null }, {}, null]) assert.equal(read(r), null, JSON.stringify(r));
});
test("고른 자리나 사양으로 열지 못해 돌렸으면 사람이 고른 것이어도 말한다. 쉬던 세션에 일을 시키지는 않는다(#6706)", () => {
  const mac = { kind: "node", id: "mac" }, central = { kind: "central" }, who = { from: "맥", to: "맥" };
  const say = (to: object, chosen: boolean, redirected = true) => movedText({ from: { place: mac }, to: { place: to }, ...(redirected ? { redirected: "앞" } : {}), request: { remaining: "보고서 마무리", ...(chosen ? { chosen } : {}) } } as unknown as Transfer, { ...who, to: to === mac ? "맥" : "중앙 컴퓨터" });
  const told = /사용자에게 이 사실을 알려 주세요\. 하던 일이 없었으면 새로 시작하지 마세요\.$/, go = /이어서 할 일: 보고서 마무리$/;
  assert.match(say(mac, true)!, /^\[라이블리\] 사용자가 고른 컴퓨터나 사양으로 열지 못해 맥에서 원래 사양으로 다시 열었습니다\./); assert.match(say(central, true)!, /열지 못해 중앙 컴퓨터에서 다시 열었습니다\./);
  for (const to of [mac, central]) { assert.match(say(to, true)!, told); assert.doesNotMatch(say(to, true)!, /이어서 할 일/); assert.match(say(to, false)!, go); }
  assert.equal(say(central, true, false), null, "고른 대로 옮겼다");
  // 다른 자리도 안 되어 처음 고른 자리에서 결국 열렸으면 고른 대로 된 것이다. 사양만 바꾸려던 것은 자리가 같아도 아니다.
  const late = (wanted: object | null) => movedText({ from: { place: mac }, to: { place: central }, redirected: "앞", request: { remaining: "보고서 마무리", chosen: true, wanted } } as unknown as Transfer, { from: "맥", to: "중앙 컴퓨터" });
  assert.equal(late(central), null); assert.match(late(mac)!, told); assert.match(late(null)!, told);
});
test("떠나지 못한 까닭은 어느 저장소인지까지 말한다(#6895)", () => {
  const m = { request: { reason: "x", remaining: "보고서 마무리", tools: [] } } as never;
  assert.match(foldedText(m, { code: "files", detail: { code: "broken-repo", path: "app/api" } }), /옮기지 못했습니다\(지금 일하는 저장소의 git 정보가 망가져 있습니다: app\/api\)\./);
  assert.match(foldedText(m, { code: "files", detail: { code: "too-large" } }), /\(폴더가 너무 큽니다\)\./);
  assert.match(foldedText(m, null), /옮기지 못했습니다\. 지금 자리에서/);
});

test("함께 쓰는 폴더에서 다른 세션의 저장소를 두고 왔으면 그렇다고 알린다", () => {
  const skipped = [{ path: ".lively", reason: "local-state" }, ...["a", "b", "c", "d", "e", "f"].map(path => ({ path, reason: "other-session" }))], left = leftOf(skipped)!;
  assert.deepEqual([left, leftOf(skipped.slice(0, 1))], [{ count: 6, paths: ["a", "b", "c", "d", "e"] }, null]);
  const m = { from: { place: { kind: "node", id: "pc" } }, to: { place: { kind: "central" } }, request: { remaining: "이어서" } } as unknown as Transfer, p = { from: "맥", to: "중앙 컴퓨터" };
  const some = /다른 세션의 저장소는 가져오지 않았습니다\(a, b, c, d, e 외 1개\)/, none = /다른 세션의 저장소/;
  assert.match(movedText(m, { ...p, left })!, some); assert.doesNotMatch(movedText(m, p)!, none);
  assert.match(recoveredText({ ...p, at: 0, replay: 0, effects: [], left }), some); assert.doesNotMatch(recoveredText({ ...p, at: 0, replay: 0, effects: [] }), none);
  assert.match(recoveredText({ ...p, at: 0, replay: 0, effects: [], left: leftOf(skipped.slice(0, 2)) }), /가져오지 않았습니다\(a\)\. 셸은/);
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
