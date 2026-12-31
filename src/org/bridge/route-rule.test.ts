// 슬랙 호출 규칙의 판정 — 이게 틀리면 에이전트가 응답하는 채널 · 사람 · 봇을 스스로 넓히거나, 사람이 정한 상한을 넘거나, 사람이 끈 호출을 다시 켠다.
import test from "node:test";
import assert from "node:assert/strict";
import { matchAgentRoute, type AgentRouteMatch } from "./agent-plan.js";
import { carriedRule, editRoute, holdNotice, routeHold, routeState, RouteRuleError, ruleRevision, sameRoute, stoppedBy, type RouteEditor, type RouteState } from "./route-rule.js";

const C1 = "C0AAAAAA1", C2 = "C0AAAAAA2", C3 = "C0AAAAAA3";
const at = (o: Partial<RouteState> = {}): RouteState => ({ match: { on: "mention", places: [C1, C2] }, external: false, enabled: true, rule: {}, created_epoch: "100.5", ...o });
const refused = (before: RouteState, patch: unknown, who: RouteEditor, why: RegExp) => assert.throws(() => editRoute(before, patch, who), (e: Error) => e instanceof RouteRuleError && why.test(e.message), JSON.stringify(patch));
/** 저장한 다음의 상태 — 조건이나 켬이 바뀌면 생성 시각이 오르고, 끈 표시에는 그 시각이 적힌다. */
const saved = (before: RouteState, patch: unknown, who: RouteEditor, epoch = "200.5"): RouteState => {
  const { rebind, ...next } = editRoute(before, patch, who), created_epoch = rebind ? epoch : before.created_epoch;
  return { ...next, created_epoch, rule: next.rule.off ? { ...next.rule, off: { ...next.rule.off, at: created_epoch } } : next.rule };
};

test("조건은 허용된 범위 안에서만 바꾼다 — 어느 창구의 누구도 넓히지 못한다", () => {
  const one = saved(at(), { slack: { places: [C1], text_has: "요약", top_level: true } }, "self");
  assert.deepEqual(one.match, { on: "mention", places: [C1], text_has: "요약", top_level: true });
  assert.deepEqual(one.rule.admin, { match: at().match, external: false });
  // 좁힌 조건은 처음 허용된 데까지 되돌린다.
  assert.deepEqual(saved(one, { slack: { places: [C1, C2], text_has: null, top_level: false } }, "self").match, at().match);
  for (const who of ["self", "member", "admin"] as const) {
    refused(one, { slack: { places: [C1, C3] } }, who, /허용된 채널/);
    refused(one, { slack: { places: null } }, who, /허용된 채널/);
    refused(one, { slack: { external: true } }, who, /외부 사람/);
    refused(one, { slack: { bots: ["B0REMIND1"] } }, who, /봇을 지정할 수 없/);
  }
  const strict = at({ match: { on: "message", from_bot: true, bots: ["B0REMIND1", "B0REMIND2"], top_level: true, text_has: "스크럼" } });
  refused(strict, { slack: { text_has: null } }, "self", /‘스크럼’/);
  refused(strict, { slack: { text_has: "회의" } }, "self", /‘스크럼’/);
  refused(strict, { slack: { top_level: false } }, "self", /스레드/);
  refused(strict, { slack: { bots: ["B0OTHER01"] } }, "self", /허용된 봇/);
  assert.deepEqual(saved(strict, { slack: { text_has: "아침 스크럼", bots: ["B0REMIND1"] } }, "self").match.bots, ["B0REMIND1"]);
});

test("사람이 정한 범위 안에서 에이전트가 바꾸고, 사람은 관리자가 허용한 데까지 되돌린다", () => {
  const byPerson = saved(at(), { slack: { places: [C2] }, daily_limit: 10 }, "member");
  refused(byPerson, { slack: { places: [C1, C2] } }, "self", /허용된 채널/);
  refused(byPerson, { daily_limit: 11 }, "self", /하루 10회/);
  refused(byPerson, { daily_limit: null }, "self", /하루 10회/);
  const lower = saved(byPerson, { daily_limit: 3 }, "self");
  assert.equal(lower.rule.daily_limit, 3);
  assert.equal(saved(lower, { daily_limit: 10 }, "self").rule.daily_limit, 10);
  const back = saved(lower, { slack: { places: [C1, C2] }, daily_limit: 40 }, "member");
  assert.deepEqual(back.match.places, [C1, C2]);
  assert.equal(saved(back, { daily_limit: 40 }, "self").rule.daily_limit, 40);
});

test("하루 횟수는 다리의 상한을 넘지 못한다 — 외부 요청을 받는 호출은 더 낮다", () => {
  assert.equal(saved(at(), { daily_limit: 300 }, "self").rule.daily_limit, 300);
  refused(at(), { daily_limit: 301 }, "self", /바꿀 수 있는 설정/);
  const open = at({ external: true });
  refused(open, { daily_limit: 51 }, "self", /50회까지/);
  // 외부를 껐다가 다시 켜는 길로도 넘지 못한다.
  const closed = saved(open, { slack: { external: false }, daily_limit: 200 }, "self");
  refused(closed, { slack: { external: true } }, "self", /50회까지/);
  assert.equal(saved(closed, { slack: { external: true }, daily_limit: 50 }, "self").external, true);
});

test("누가 껐는지 구분한다 — 그 뒤에 규칙이 다시 저장되면 관리자가 끈 것으로 본다", () => {
  assert.equal(stoppedBy(at()), null);
  assert.equal(stoppedBy(at({ enabled: false })), "admin", "표시가 없는 종전 규칙");
  const own = saved(at(), { enabled: false }, "self"), person = saved(at(), { enabled: false }, "member"), admin = saved(at(), { enabled: false }, "admin");
  assert.deepEqual([own, person, admin].map(stoppedBy), ["self", "member", "admin"]);
  assert.equal(stoppedBy({ ...own, created_epoch: "300.5" }), "admin", "표시를 모르는 판이 다시 저장했다");
  assert.equal(stoppedBy(saved(own, { enabled: true }, "self")), null);
  // 관리자가 끈 호출의 설명을 에이전트가 고쳐도 자기가 끈 것이 되지 않는다.
  assert.equal(stoppedBy(saved(admin, { description: "다음 달에 다시 쓴다" }, "self")), "admin");
  assert.equal(stoppedBy(saved(person, { enabled: false, description: "메모" }, "self")), "member");
});

test("설명 · 기간 · 제외일 · 횟수만 바꾸면 이미 받은 요청을 물리지 않는다", () => {
  const window = { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" };
  for (const patch of [{ description: "요약" }, { active_window: window }, { exceptions: ["2026-12-25"] }, { daily_limit: 5 }]) assert.equal(editRoute(at(), patch, "self").rebind, false, JSON.stringify(patch));
  assert.equal(editRoute(at(), { slack: { places: [C1] } }, "self").rebind, true);
  assert.equal(editRoute(at(), { enabled: false }, "self").rebind, true);
  assert.equal(sameRoute(at(), editRoute(at(), { enabled: true, slack: { places: [C1, C2], top_level: false } }, "self")), true);
  assert.equal(sameRoute(at(), editRoute(at(), { description: "요약" }, "self")), false);
});

test("모르는 항목과 빈 변경은 거절한다 — 받는 종류와 업무는 여기서 바꾸지 않는다", () => {
  for (const patch of [{}, undefined, { agent: "other" }, { routine: "scrum" }, { delay_seconds: 5 }, { slack: { on: "dm" } }, { slack: { from_bot: false } }, { exceptions: ["2026-13-40"] }, { slack: { places: [] } }]) refused(at(), patch, "admin", /바꿀 수 있는 설정/);
});

test("기간 · 제외일 · 하루 횟수 — 걸리면 까닭과 부른 사람이 읽을 안내를 준다", () => {
  const now = Date.parse("2026-12-24T16:30:00Z"), seoul = { now, timezone: "Asia/Seoul", used: 0 };
  assert.equal(routeHold({}, seoul), null);
  assert.equal(routeHold({ daily_limit: 2 }, { ...seoul, used: 1 }), null);
  const full = routeHold({ daily_limit: 2 }, { ...seoul, used: 2 })!;
  assert.match(full.why, /하루 실행 한도/);
  assert.match(holdNotice("편집", full), /^지금은 «편집»에게 일을 맡길 수 없어요\. 24시간에 2번까지/);
  // 제외일은 웍스의 시간대로 센다 — 같은 때가 서울은 25일, 런던은 24일이다.
  assert.ok(routeHold({ exceptions: ["2026-12-25"] }, seoul));
  assert.equal(routeHold({ exceptions: ["2026-12-25"] }, { ...seoul, timezone: "Europe/London" }), null);
  const early = routeHold({ active_window: { start: "2026-12-26T00:00:00Z", end: "2026-12-28T00:00:00Z" } }, seoul)!;
  assert.match(early.cause, /12월 26일 09:00부터/);
  assert.match(routeHold({ active_window: { start: "2026-12-01T00:00:00Z", end: "2026-12-10T00:00:00Z" } }, seoul)!.cause, /기간이 끝났/);
});

test("관리자가 다리를 다시 저장하면 기간 · 제외일 · 횟수를 잇고 범위는 새 조건이 정한다", () => {
  const before = saved(at(), { daily_limit: 5, exceptions: ["2026-12-25"], slack: { places: [C1] } }, "member");
  const row = { match: before.match, external: false, enabled: true, rule: before.rule, created_epoch: "200.5" };
  const next: AgentRouteMatch = { on: "mention", places: [C3] }, rule = carriedRule(row, { match: next, external: false })!;
  assert.deepEqual([rule.daily_limit, rule.exceptions], [5, ["2026-12-25"]]);
  const now = at({ match: next, rule, created_epoch: "300.5" });
  refused(now, { slack: { places: [C1] } }, "self", /허용된 채널/);
  refused(now, { daily_limit: 6 }, "self", /하루 5회/);
  assert.equal(carriedRule({ rule: null }, { match: next, external: false }), null);
  assert.equal(carriedRule({ rule: { ...before.rule, daily_limit: 200 } }, { match: next, external: true })!.daily_limit, 50);
});

test("규칙의 판은 내용이 같을 때만 같다", () => {
  const row = { bridge_id: "liv", seq: 1, created_epoch: "100.5", agent_key: "a", match: { on: "mention" }, routine: null, external: false, enabled: true, created_by: "boss", rule: null };
  assert.equal(ruleRevision(row), ruleRevision({ ...row }));
  assert.ok(Number.isSafeInteger(ruleRevision(row)));
  for (const change of [{ rule: { daily_limit: 1 } }, { enabled: false }, { created_epoch: "100.6" }]) assert.notEqual(ruleRevision(row), ruleRevision({ ...row, ...change }), JSON.stringify(change));
  assert.equal(routeState({ ...row, rule: "깨진 값" }).rule.daily_limit, undefined);
  assert.ok(matchAgentRoute([{ seq: 1, agent_key: "a", match: { on: "mention" }, routine: null, external: false, enabled: true, rule: { daily_limit: 1 } }], { on: "mention", channel: C1, ts: "1", thread_ts: "1", in_thread: false, text: "", from_bot: false, top_level: true, sender: null }));
});
