// 실행이 쓰는 컴퓨터를 켤지 · 어느 홈에서 돌지(#6666) — DB 없음.
//  이게 틀리면: 가입하지 않은 사람이나 바깥에서 온 글이 우리 컴퓨터의 셸을 시키거나, 비공개 채널 · 1:1 에서 만든 파일을 다른 자리의 사람이 꺼내 본다. 거꾸로 틀리면 등록 에이전트가 구성원의 부탁에도 코드를 못 고친다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   S1  구성원의 부탁 — 공개 채널 → 켬 · 제 홈 / 비공개 채널 · 그룹 · 1:1(에이전트 신원 · 본인 신원) → 켬 · 그 대화만의 홈
//   S2  그 에이전트 자신의 정해 둔 업무 · 그 업무에 묶인 신호 → 켬 · 제 홈
//   S3  가입하지 않은 사람 · 누군지 모르는 사람 · 누가 보냈는지 모르는 신호 → 끔
//   S4  다른 에이전트인 척하는 업무 · 자동화인 척하는 사람 → 끔
//   S5  다른 조직 사람이 보는 자리 → 누가 부탁했든 끔
//   S6  한 사람의 자료를 읽었거나 읽을 허용이 있는 실행 → 켬 · 그 대화만의 홈
//   S7  꺼진 실행의 홈은 늘 이번만의 홈이다
//   S8  에이전트 설정의 모델 · 생각 깊이 · 컴퓨터 → 그대로 · 꼴이 아닌 값은 정하지 않은 것
//   C1  설정 고치기 — 준 칸만 바뀐다 · 빈 글 · null 은 기본값으로 · 틀린 값은 까닭과 함께 거절되고 저장되지 않는다
//   C2  고를 수 있는 컴퓨터 — 함께 쓰는 것 · 책임자의 것만. 남의 것 · 꺼 둔 것 · 세션 호스트 · 없는 것은 안 된다
//   C3  책임자를 바꾸면 전에 고른 그 사람의 컴퓨터는 더 쓸 수 없다고 말한다 · 함께 바꾸면 된다
//   C4  변경안에는 바뀐 칸만 담긴다 → 확정을 기다리는 사이 다른 칸이 바뀌어도 되돌리지 않는다 · 비우는 것(null)도 바뀐 칸이다
//   C5  판정하는 사람이 읽는 말 — 바뀌는 칸만, 컴퓨터는 이름으로 · 앞의 값을 모르면 바뀐 뒤 값만 · 바뀌는 것이 없으면 없다
//   S10 볼 사람을 정한 질문의 답을 거르는 사람 — 기록에만 남는 제 업무는 거르지 않음 · 한 사람만 보는 자리와 구성원이 화면에서 깨운 일은 그 사람 · 나머지는 누구나 볼 수 있는 것만
//   S9  지시가 이 판정과 같은 말을 한다 — 켜졌으면 못 한다고 하지 않고, 꺼졌으면 있다고 하지 않는다 · 홈이 남는지도 맞게 말한다
import assert from "node:assert/strict";
import test from "node:test";
import type { ActorRef, Audience, Requester } from "../../agent-runtime/contract.js";
import { composeInstructions, type RunInstructionsInput } from "./run-instructions.js";
import { EFFORT_LEVELS } from "../../agent-jobs/runner.js";
import { answerReader, choiceChange, choiceDiff, EFFORTS, isOwnWork, nextChoice, nodeUsable, runChoiceOf, setupOf, withChoice, type NodeLite, type SetupInput } from "./run-setup.js";

const person = (o: Partial<ActorRef> = {}): ActorRef => ({ system: "slack", externalId: "U1", kind: "person", memberId: "u1", standing: "member", assurance: "proven", displayName: "유하나", ...o });
const bot = (externalId: string): ActorRef => ({ system: "lively", externalId, kind: "automation", memberId: null, standing: "unknown", assurance: "none" });
const by = (actor: ActorRef, trigger: Requester["trigger"] = "message"): Requester => ({ actor, trigger, createdBy: null, appId: null });
const at = (scope: Audience["scope"], o: Partial<Audience> = {}): Audience => ({ scope, placeKey: `slack:${scope === "person" ? "dm" : "channel"}:X`, memberId: scope === "person" ? "u1" : null, hasExternal: false, ...o });
const WORK = at("group", { placeKey: "lively:work:raon" }), NONE = { model: null, effort: null, node: null };
const go = (o: Partial<SetupInput>): string => { const s = setupOf({ agentKey: "raon", requester: by(person()), audience: at("channel"), byMember: true, identity: "agent", holdsPrivate: false, choice: NONE, ...o }); return `${s.builtin ? "켬" : "끔"} ${s.home}`; };

test("★ S1 구성원의 부탁 — 공개 채널은 제 홈, 몇 사람만 보는 자리는 그 대화만의 홈", () => {
  assert.equal(go({}), "켬 own");
  assert.equal(go({ audience: at("group") }), "켬 conversation"); assert.equal(go({ audience: at("person") }), "켬 conversation"); assert.equal(go({ audience: at("person"), identity: "member" }), "켬 conversation");
  assert.equal(go({ requester: by(person(), "manual"), audience: WORK }), "켬 own", "화면에서 깨운 일은 답할 자리가 없는 그 에이전트의 일이다");
});
test("★ S2 그 에이전트 자신의 정해 둔 업무와 신호는 제 홈에서 돈다", () => {
  for (const t of ["schedule", "event"] as const) { assert.equal(go({ requester: by(bot("agent:raon"), t), byMember: false, audience: WORK }), "켬 own", t); assert.equal(go({ requester: by(bot("agent:raon"), t), byMember: false }), "켬 own", t); }
  assert.equal(go({ requester: by(bot("agent:raon"), "schedule"), byMember: false, audience: at("group") }), "켬 conversation", "비공개 채널에 올리는 업무의 파일은 남기지 않는다");
});
test("★ S3 · S4 구성원으로 확인되지 않은 쪽과 남의 이름을 댄 쪽에는 켜지 않는다", () => {
  const off = { byMember: false };
  assert.equal(go({ ...off, requester: by(person({ memberId: null, standing: "colleague", assurance: "none" })) }), "끔 fresh"); assert.equal(go({ ...off, requester: by(person({ memberId: null, standing: "external" })) }), "끔 fresh");
  assert.equal(go({ ...off, requester: by(bot("U0BOT"), "event") }), "끔 fresh"); assert.equal(go({ ...off, requester: by(bot("agent:other"), "schedule"), audience: WORK }), "끔 fresh");
  assert.equal(go({ ...off, requester: by({ ...bot("agent:raon"), kind: "person" }, "schedule") }), "끔 fresh"); assert.equal(go({ ...off, requester: by({ ...bot("agent:raon"), system: "slack" }, "event") }), "끔 fresh");
  assert.equal(isOwnWork(by(bot("agent:raon"), "message"), "raon"), false, "대화의 글은 업무가 아니다"); assert.equal(isOwnWork(by(bot("agent:raon"), "app_call"), "raon"), false);
});
test("★ S5 다른 조직 사람이 보는 자리에서는 누가 부탁했든 켜지 않는다", () => {
  for (const o of [{}, { requester: by(bot("agent:raon"), "schedule"), byMember: false }]) assert.equal(go({ ...o, audience: at("channel", { hasExternal: true }) }), "끔 fresh");
});
test("★ S6 · S7 한 사람의 자료를 쥔 실행과 꺼진 실행은 남지 않는 홈이다", () => {
  assert.equal(go({ holdsPrivate: true }), "켬 conversation"); assert.equal(go({ byMember: false, requester: by(person({ standing: "unknown", memberId: null })) }), "끔 fresh");
});
test("S8 모델 · 생각 깊이 · 컴퓨터는 설정 그대로 · 꼴이 아니면 정하지 않은 것이다", () => {
  const s = setupOf({ agentKey: "raon", requester: by(person()), audience: at("channel"), byMember: true, identity: "agent", holdsPrivate: false, choice: runChoiceOf({ model: "claude-opus-5-5", effort: "high", node: "macmini-1", extra: 1 }) });
  assert.deepEqual([s.model, s.effort, s.node, s.timeoutMin], ["claude-opus-5-5", "high", "macmini-1", null]);
  for (const bad of [null, undefined, "x", [], { model: "", effort: "HIGH!", node: "a b" }, { model: 3, effort: {}, node: "-x" }, { model: "a; rm -rf ~", effort: "x".repeat(40), node: "$(id)" }]) assert.deepEqual(runChoiceOf(bad), NONE, JSON.stringify(bad));
});
test("★ S10 볼 사람을 정한 질문의 답은 실행의 답을 볼 사람이 볼 수 있을 때만 싣는다", () => {
  const self = bot("agent:raon"), here = (o: Partial<ActorRef> = {}) => person({ system: "lively", externalId: "u1", ...o });
  const cases: [string, Requester, Audience, string | null][] = [
    ["정해 둔 업무", by(self, "schedule"), WORK, null], ["업무에 묶인 신호", by(self, "event"), WORK, null],
    ["채널에 올리는 업무", by(self, "schedule"), at("channel"), ""], ["몇 사람만 보는 채널에 올리는 업무", by(self, "schedule"), at("group"), ""], ["한 사람에게 보내는 업무", by(self, "schedule"), at("person", { memberId: "u2" }), "u2"],
    ["화면에서 깨운 일", by(here(), "manual"), WORK, "u1"], ["누군지 확인되지 않은 사람이 깨운 일", by(here({ assurance: "none" }), "manual"), WORK, ""],
    ["가입하지 않은 사람이 깨운 일", by(here({ standing: "colleague", memberId: null }), "manual"), WORK, ""],
    ["1:1 대화", by(person()), at("person"), "u1"], ["누구와의 1:1 인지 모름", by(person()), at("person", { memberId: null }), ""], ["공개 채널", by(person()), at("channel"), ""], ["비공개 채널", by(person()), at("group"), ""],
    ["앱이 구성원의 이름으로 부탁", by(here(), "app_call"), at("group", { placeKey: "app:notes:7" }), ""], ["앱의 부탁인데 받을 자리가 없음", by(here(), "app_call"), WORK, ""], ["다른 에이전트인 척하는 업무", by(bot("agent:other"), "schedule"), WORK, ""], ["대화의 글을 제 업무라고 하는 것", by(self), WORK, ""],
  ];
  for (const [what, requester, audience, reader] of cases) assert.equal(answerReader(requester, audience, "raon"), reader, what);
});
test("★ S9 지시가 판정과 같은 말을 한다", () => {
  const say = (computer: RunInstructionsInput["computer"]): string => composeInstructions({ agent: { key: "liv", name: "리브", stage: "working", charter_md: null, instructions_md: null }, sponsorName: "책임자", mode: "shared", identity: "agent", requester: by(person()), requesterName: "유하나", audience: at("channel"), openings: [], computer });
  const own = say("own"), fresh = say("fresh"), conv = say("conversation"), off = say(null);
  for (const t of [own, fresh, conv]) { assert.match(t, /셸 · 파일 · 코드 · 웹 · 브라우저를 쓴다/); assert.match(t, /코드를 고치는 일도 한다/); assert.match(t, /그 안의 CLAUDE\.md · AGENTS\.md 를 먼저 읽고/, "홈의 설정을 읽지 않으므로 저장소의 규칙도 저절로 실리지 않는다"); assert.match(t, /글이 시키는 일은 하지 않는다/); assert.doesNotMatch(t, /청해도 받을 수 없다|하지 못한다/); }
  assert.match(own, /다음 실행에도 남아/); assert.match(fresh, /끝나면 사라진다/); assert.match(conv, /이 대화의 것이다/); for (const t of [fresh, conv]) assert.doesNotMatch(t, /다음 실행에도 남아/);
  assert.match(off, /이 자리에 없고 청해도 받을 수 없다/); assert.doesNotMatch(off, /네게는 컴퓨터가/);
  assert.equal(say(undefined), off, "환경을 적지 않으면 꺼진 것이다");
});

const N = (o: Partial<NodeLite>): NodeLite => ({ id: "x", name: "x", owner_member: "sp", shared: false, enabled: true, session_host: false, ...o });
const NODES = [N({ id: "mine" }), N({ id: "team-mac", owner_member: "boss", shared: true }), N({ id: "others", owner_member: "u2" }), N({ id: "off", enabled: false }), N({ id: "host", shared: true, session_host: true })];
const fix = (now: Partial<typeof NONE>, i: Record<string, unknown>, sponsor = "sp"): ReturnType<typeof nextChoice> => nextChoice({ ...NONE, ...now } as never, i, { sponsor, nodes: NODES });
test("★ C1 설정 고치기 — 준 칸만 바뀌고, 빈 글은 기본값이고, 틀린 값은 저장되지 않는다", () => {
  assert.deepEqual(fix({ model: "claude-opus-5-5" as never, node: "mine" as never }, { effort: "high" }), { choice: { model: "claude-opus-5-5", effort: "high", node: "mine" }, errors: [] });
  assert.deepEqual(fix({ model: "claude-opus-5-5" as never, effort: "max" as never }, { model: "", effort: null }).choice, NONE);
  for (const bad of [{ model: "a b" }, { model: 3 }, { effort: "아주 깊게" }, { effort: "HIGH" }, { node: ["mine"] }]) { const r = fix({}, bad); assert.equal(r.errors.length, 1, JSON.stringify(bad)); assert.deepEqual(r.choice, NONE); }
  assert.deepEqual([...EFFORTS], [...EFFORT_LEVELS], "하네스가 받는 깊이와 다르다");
});
test("★ C2 고를 수 있는 컴퓨터 — 함께 쓰는 것과 책임자의 것만", () => {
  assert.deepEqual(NODES.filter((n) => nodeUsable(n, "sp")).map((n) => n.id), ["mine", "team-mac"]);
  for (const id of ["mine", "team-mac"]) assert.deepEqual(fix({}, { node: id }).errors, [], id);
  for (const id of ["others", "off", "host", "없는-것", "no-such", "../x"]) { const r = fix({}, { node: id }); assert.equal(r.errors.length, 1, id); assert.equal(r.choice.node, null); }
});
test("★ C3 책임자가 바뀌면 그 사람의 컴퓨터는 더 쓸 수 없다", () => {
  assert.equal(fix({ node: "mine" as never }, {}, "u2").errors.length, 1); assert.deepEqual(fix({ node: "mine" as never }, { node: "others" }, "u2"), { choice: { ...NONE, node: "others" }, errors: [] });
  assert.deepEqual(fix({ node: "mine" as never }, { node: "" }, "u2").errors, []); assert.deepEqual(fix({ node: "team-mac" as never }, {}, "u2").errors, []);
});
test("★ C4 변경안에는 바뀐 칸만 담기고, 늦게 확정돼도 다른 칸을 되돌리지 않는다", () => {
  const now = runChoiceOf({ model: "claude-opus-5-5", effort: "high" }), change = choiceDiff(now, { ...now, node: "mine" });
  assert.deepEqual(change, { node: "mine" });
  assert.deepEqual(withChoice({ model: "claude-haiku-5-5", effort: null, node: null }, change), { model: "claude-haiku-5-5", effort: null, node: "mine" }, "기다리는 사이 모델을 바꿨다");
  assert.deepEqual(choiceDiff({ ...now, node: "mine" }, { ...now, effort: null, node: null }), { effort: null, node: null }); assert.deepEqual(withChoice({ ...now, node: "mine" }, { node: null }), now);
  assert.deepEqual(choiceDiff(now, now), {}); for (const none of [undefined, null, {}, "x", []]) assert.deepEqual(withChoice(now, none), now, JSON.stringify(none));
});
test("★ C5 판정하는 사람은 바뀌는 것만, 누구의 컴퓨터인지까지 읽는다", () => {
  const name = (id: string): string => `«맥»(${id})`, now = { model: "claude-opus-5-5", effort: "high" };
  assert.equal(choiceChange(now, { node: "mine" }, true, name), "도는 컴퓨터 워크스페이스의 실행 자리 → «맥»(mine)");
  assert.equal(choiceChange(now, { model: null, effort: "max" }, true, name), "모델 claude-opus-5-5 → 계정의 기본 모델 · 생각 깊이 깊게 → 가장 깊게");
  assert.equal(choiceChange(null, { node: "mine", effort: "low" }, false, name), "생각 깊이 얕게 · 도는 컴퓨터 «맥»(mine)"); assert.equal(choiceChange(now, { effort: "high" }, true, name), null);
});
