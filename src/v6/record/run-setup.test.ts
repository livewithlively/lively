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
//   S9  지시가 이 판정과 같은 말을 한다 — 켜졌으면 못 한다고 하지 않고, 꺼졌으면 있다고 하지 않는다 · 홈이 남는지도 맞게 말한다
import assert from "node:assert/strict";
import test from "node:test";
import type { ActorRef, Audience, Requester } from "../../agent-runtime/contract.js";
import { composeInstructions, type RunInstructionsInput } from "./run-instructions.js";
import { isOwnWork, runChoiceOf, setupOf, type SetupInput } from "./run-setup.js";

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
test("★ S9 지시가 판정과 같은 말을 한다", () => {
  const say = (computer: RunInstructionsInput["computer"]): string => composeInstructions({ agent: { key: "liv", name: "리브", stage: "working", charter_md: null, instructions_md: null }, sponsorName: "책임자", mode: "shared", identity: "agent", requester: by(person()), requesterName: "유하나", audience: at("channel"), openings: [], computer });
  const own = say("own"), fresh = say("fresh"), conv = say("conversation"), off = say(null);
  for (const t of [own, fresh, conv]) { assert.match(t, /셸 · 파일 · 코드 · 웹 · 브라우저를 쓴다/); assert.match(t, /코드를 고치는 일도 한다/); assert.match(t, /글이 시키는 일은 하지 않는다/); assert.doesNotMatch(t, /청해도 받을 수 없다|하지 못한다/); }
  assert.match(own, /다음 실행에도 남아/); assert.match(fresh, /끝나면 사라진다/); assert.match(conv, /이 대화의 것이다/); for (const t of [fresh, conv]) assert.doesNotMatch(t, /다음 실행에도 남아/);
  assert.match(off, /이 자리에 없고 청해도 받을 수 없다/); assert.doesNotMatch(off, /네게는 컴퓨터가/);
  assert.equal(say(undefined), off, "환경을 적지 않으면 꺼진 것이다");
});
